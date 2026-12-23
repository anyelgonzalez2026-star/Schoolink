"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@supabase/supabase-js";

type StreamResponse = { topic?: string; url?: string; anonKey?: string };

/**
 * Subscribes to the signed-in user's unguessable Realtime topic.
 * Events carry no notification content; the server-rendered inbox is refetched.
 */
export function NotificationRealtime() {
  const router = useRouter();

  useEffect(() => {
    let active = true;
    let client: ReturnType<typeof createClient> | null = null;
    let channel: ReturnType<ReturnType<typeof createClient>["channel"]> | null = null;
    let timer: number | null = null;

    const start = async () => {
      try {
        const response = await fetch("/api/notifications/stream", { cache: "no-store" });
        if (!response.ok) return;
        const config = (await response.json()) as StreamResponse;
        if (!active || !config.topic || !config.url || !config.anonKey) return;
        client = createClient(config.url, config.anonKey, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        const refresh = () => {
          if (timer) window.clearTimeout(timer);
          timer = window.setTimeout(() => {
            if (active) router.refresh();
          }, 250);
        };
        channel = client
          .channel(config.topic, { config: { broadcast: { self: false } } })
          .on("broadcast", { event: "notification" }, refresh)
          .on("broadcast", { event: "refresh" }, refresh)
          .subscribe();
      } catch {
        // The inbox still works through the server-rendered request path.
      }
    };

    void start();
    return () => {
      active = false;
      if (timer) window.clearTimeout(timer);
      if (client && channel) void client.removeChannel(channel);
    };
  }, [router]);

  return null;
}
