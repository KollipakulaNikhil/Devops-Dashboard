import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "ssh2";
import { config } from "../config.js";
import { HttpError } from "../lib/http.js";
import { prisma } from "../lib/prisma.js";

/**
 * Controlled SSH (Module 7). The platform never runs arbitrary commands:
 * only the operations below, with arguments validated against strict
 * patterns. Host keys are pinned on first connection (trust on first use)
 * and any later mismatch is refused.
 */
export const SSH_OPERATIONS = {
  containers: { label: "List containers", needsTarget: false },
  stats: { label: "Container resource usage", needsTarget: false },
  system: { label: "Uptime, disk and memory", needsTarget: false },
  logs: { label: "Container logs", needsTarget: true },
  restart: { label: "Restart container", needsTarget: true, mutating: true },
} as const;

export type SshOperation = keyof typeof SSH_OPERATIONS;

const CONTAINER = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

export function buildCommand(op: SshOperation, target?: string, opts: { tail?: number } = {}): string {
  if (SSH_OPERATIONS[op].needsTarget && (!target || !CONTAINER.test(target))) {
    throw new HttpError(400, "Invalid container name");
  }
  switch (op) {
    case "containers":
      return "docker ps -a --no-trunc --format '{{json .}}'";
    case "stats":
      return "docker stats --no-stream --format '{{json .}}'";
    case "system":
      return "uptime; echo ---; df -hP /; echo ---; free -m";
    case "logs": {
      const tail = Math.max(1, Math.min(2000, Math.floor(opts.tail ?? 300)));
      return `docker logs --timestamps --tail ${tail} ${target} 2>&1`;
    }
    case "restart":
      return `docker restart ${target}`;
  }
}

const MAX_OUTPUT = 1_000_000;

let cachedKey: string | null | undefined;
function privateKey(): string {
  if (cachedKey === undefined) {
    try {
      cachedKey = config.SSH_PRIVATE_KEY_PATH ? readFileSync(config.SSH_PRIVATE_KEY_PATH, "utf8") : null;
    } catch {
      cachedKey = null;
    }
  }
  if (!cachedKey) throw new HttpError(503, "SSH is not configured. Set SSH_PRIVATE_KEY_PATH to a deploy key the servers trust.");
  return cachedKey;
}

export const sshConfigured = () => Boolean(config.SSH_PRIVATE_KEY_PATH);

export async function runOperation(serverId: string, op: SshOperation, target?: string, opts: { tail?: number } = {}) {
  const command = buildCommand(op, target, opts);
  return exec(serverId, command);
}

export function restartContainer(serverId: string, container: string) {
  return runOperation(serverId, "restart", container);
}

async function exec(serverId: string, command: string): Promise<{ code: number; output: string; pinnedHostKey?: string }> {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) throw new HttpError(404, "Server not found");
  if (!server.sshUser) throw new HttpError(400, "This server has no SSH user configured");
  const key = privateKey();

  let seenKey: string | null = null;
  const result = await new Promise<{ code: number; output: string }>((resolve, reject) => {
    const conn = new Client();
    let output = "";
    const timer = setTimeout(() => {
      conn.end();
      reject(new HttpError(504, "SSH command timed out after 30 s"));
    }, 30_000);
    conn
      .on("ready", () => {
        conn.exec(command, (err, stream) => {
          if (err) {
            clearTimeout(timer);
            conn.end();
            return reject(new HttpError(502, `SSH exec failed: ${err.message}`));
          }
          const collect = (d: Buffer) => {
            if (output.length < MAX_OUTPUT) output += d.toString("utf8");
          };
          stream.on("data", collect);
          stream.stderr.on("data", collect);
          stream.on("close", (code: number | null) => {
            clearTimeout(timer);
            conn.end();
            resolve({ code: code ?? 0, output: output.slice(0, MAX_OUTPUT) });
          });
        });
      })
      .on("error", (err) => {
        clearTimeout(timer);
        reject(new HttpError(502, `SSH connection to ${server.name} failed: ${err.message}`));
      })
      .connect({
        host: server.host,
        port: server.sshPort,
        username: server.sshUser!,
        privateKey: key,
        readyTimeout: 15_000,
        hostVerifier: ((hostKey: Buffer) => {
          seenKey = createHash("sha256").update(hostKey).digest("base64");
          return !server.hostKeySha256 || server.hostKeySha256 === seenKey;
        }) as never,
      });
  }).catch((err) => {
    if (server.hostKeySha256 && seenKey && seenKey !== server.hostKeySha256) {
      throw new HttpError(
        409,
        `Host key for ${server.name} changed (expected SHA256:${server.hostKeySha256}, got SHA256:${seenKey}). ` +
          "If the server was rebuilt, an admin can reset the pinned key.",
      );
    }
    throw err;
  });

  if (!server.hostKeySha256 && seenKey) {
    await prisma.server.update({ where: { id: server.id }, data: { hostKeySha256: seenKey } });
    return { ...result, pinnedHostKey: seenKey };
  }
  return result;
}

/** Parse `docker ps --format '{{json .}}'` / `docker stats` output (one JSON object per line). */
export function parseJsonLines(output: string): Record<string, string>[] {
  return output
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("{"))
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Record<string, string>];
      } catch {
        return [];
      }
    });
}
