"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

function minutes(value: string): number {
  const [hour, minute] = value.split(":").map(Number);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;
  return Math.max(0, Math.min(1439, hour * 60 + minute));
}

function isQuietNow(start: string, end: string): boolean {
  const now = new Date();
  const current = now.getHours() * 60 + now.getMinutes();
  const from = minutes(start);
  const to = minutes(end);
  if (from === to) return false;
  return from < to ? current >= from && current < to : current >= from || current < to;
}

export function BrowserNotifications() {
  const [status, setStatus] = useState<"default" | "granted" | "denied" | "unsupported">("default");
  const seen = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (typeof window === "undefined" || !("Notification" in window)) { setStatus("unsupported"); return; }
    setStatus(Notification.permission as "default" | "granted" | "denied");
  }, []);

  useEffect(() => {
    if (status !== "granted") return;
    let stop = false;
    async function poll() {
      try {
        const res = await fetch("/api/notifications/latest", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as {
          notifications: Array<{ id: string; title: string; body: string; link: string; priority?: string }>;
          browser?: boolean;
          quiet_start?: string;
          quiet_end?: string;
        };
        if (data.browser === false) return;
        for (const n of data.notifications) {
          if (stop || seen.current.has(n.id)) continue;
          seen.current.add(n.id);
          if (localStorage.getItem(`notif-seen-${n.id}`)) continue;
          if (isQuietNow(data.quiet_start || "21:00", data.quiet_end || "07:00") && n.priority !== "urgent") {
            localStorage.setItem(`notif-quiet-${n.id}`, "1");
            continue;
          }
          new Notification(n.title, { body: n.body || "Schoolink", tag: n.id });
          localStorage.setItem(`notif-seen-${n.id}`, "1");
        }
      } catch {}
    }
    poll();
    const timer = setInterval(poll, 45000);
    return () => { stop = true; clearInterval(timer); };
  }, [status]);

  async function enable() {
    if (!("Notification" in window)) { setStatus("unsupported"); return; }
    const result = await Notification.requestPermission();
    setStatus(result as "default" | "granted" | "denied");
    if (result === "granted") new Notification("Schoolink notifications are on", { body: "You will get a browser alert for new school activity." });
  }

  if (status === "granted") return <span className="badge badge-green"><Icon name="bell" size={12} /> Browser alerts on</span>;
  if (status === "denied") return <span className="badge">Browser alerts blocked</span>;
  if (status === "unsupported") return <span className="badge">Browser alerts unsupported</span>;
  return <button className="btn btn-sm" onClick={enable} type="button"><Icon name="bell" /> Enable browser alerts</button>;
}
