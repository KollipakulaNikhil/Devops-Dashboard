import { createHmac } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import { allowedOrigin, config } from "../config.js";
import { prisma } from "./prisma.js";
import { SESSION_COOKIE } from "../middleware/auth.js";

let io: Server | null = null;

// A separate key, so a socket token is never accepted as a session.
const socketKey = () => createHmac("sha256", config.JWT_SECRET).update("socket").digest("hex");

export function issueSocketToken(userId: string) {
  return jwt.sign({ sub: userId }, socketKey(), { expiresIn: "1m" });
}

export function initRealtime(server: HttpServer) {
  io = new Server(server, { cors: { origin: allowedOrigin, credentials: true } });

  io.use(async (socket, next) => {
    const ticket: unknown = socket.handshake.auth?.token;
    const cookie = socket.handshake.headers.cookie ?? "";
    const session = cookie
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${SESSION_COOKIE}=`))
      ?.slice(SESSION_COOKIE.length + 1);
    if (typeof ticket !== "string" && !session) return next(new Error("unauthorized"));
    try {
      const { sub } = (typeof ticket === "string" ? jwt.verify(ticket, socketKey()) : jwt.verify(decodeURIComponent(session!), config.JWT_SECRET)) as { sub: string };
      // Live events cover every repository, so outside collaborators don't receive them.
      const user = await prisma.user.findUnique({ where: { id: sub }, select: { active: true, external: true } });
      if (!user?.active || user.external) return next(new Error("unauthorized"));
      socket.data.userId = sub;
      next();
    } catch {
      next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    // Personal room for notifications. Joined server-side so clients can't pick another user's room.
    if (socket.data.userId) socket.join(`user:${socket.data.userId}`);
    socket.on("subscribe:pr", (id: string) => socket.join(`pr:${id}`));
    socket.on("unsubscribe:pr", (id: string) => socket.leave(`pr:${id}`));
  });
}

export function disconnectUser(userId: string) {
  io?.in(`user:${userId}`).disconnectSockets(true);
}

export function emit(event: string, payload: unknown, room?: string) {
  if (!io) return;
  (room ? io.to(room) : io).emit(event, payload);
}

/** Record an activity-feed entry and push it to connected clients. */
export async function recordActivity(input: {
  type: string;
  title: string;
  actorLogin?: string | null;
  repoFullName?: string | null;
  url?: string | null;
  severity?: "info" | "success" | "warning" | "error";
}) {
  const event = await prisma.activityEvent.create({
    data: { ...input, severity: input.severity ?? "info" },
  });
  emit("activity", event);
  return event;
}
