"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { api, socketUrl } from "./api";

/** Minimal data-fetching hook: { data, error, loading, reload }. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(Boolean(path));
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!path) return;
    const id = ++seq.current;
    setLoading(true);
    try {
      const result = await api<T>(path);
      if (id === seq.current) {
        setData(result);
        setError(null);
      }
    } catch (e) {
      if (id === seq.current) setError(e as Error);
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, error, loading, reload, setData };
}

let socket: Socket | null = null;
function getSocket() {
  socket ??= io(socketUrl(), {
    withCredentials: true,
    transports: ["websocket", "polling"],
    // Fetched through this origin on every (re)connect: the session cookie isn't sent to an API on another domain.
    auth: (send) => {
      api<{ token: string }>("/auth/socket-token").then(send, () => send({}));
    },
  });
  return socket;
}

/** Subscribe to a realtime event (optionally inside a room such as `pr:<id>`). */
export function useRealtime<T>(event: string, handler: (payload: T) => void, room?: string) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    const s = getSocket();
    const fn = (p: T) => ref.current(p);
    s.on(event, fn);
    if (room?.startsWith("pr:")) s.emit("subscribe:pr", room.slice(3));
    return () => {
      s.off(event, fn);
      if (room?.startsWith("pr:")) s.emit("unsubscribe:pr", room.slice(3));
    };
  }, [event, room]);
}
