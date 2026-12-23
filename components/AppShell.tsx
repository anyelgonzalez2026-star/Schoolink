"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "./icons";
import { Avatar } from "./ui";
import { isActive, navFor } from "@/lib/nav";
import type { SessionUser } from "@/lib/auth";
import { ROLE_LABELS } from "@/lib/role-labels";
import { signOutAction } from "@/app/actions/auth";

export function AppShell({ user, unread, children }: { user: SessionUser; unread: number; children: React.ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [offline, setOffline] = useState(false);
  const sections = useMemo(() => navFor(user), [user]);
  const verifiedMember = user.membership_status === "verified" && (!!user.school_id || user.role === "district_admin");
  const accountLabel = user.school_name || (user.role === "district_admin" ? user.district_name : verifiedMember ? "Schoolink" : "Personal account");

  useEffect(() => {
    const t = (document.documentElement.dataset.theme as "light" | "dark") || "light";
    setTheme(t);
  }, []);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("schoolink.accessibility.v1");
      if (!raw) return;
      const prefs = JSON.parse(raw) as { textSize?: number; lineSpacing?: number; wideFont?: boolean; contrast?: boolean; reducedMotion?: boolean; focusMode?: boolean };
      document.body.classList.toggle("a11y-wide-font", prefs.wideFont === true);
      document.body.classList.toggle("a11y-contrast", prefs.contrast === true);
      document.body.classList.toggle("a11y-reduce-motion", prefs.reducedMotion === true);
      document.body.classList.toggle("a11y-focus-mode", prefs.focusMode === true);
      document.body.classList.toggle("a11y-lines", true);
      document.body.style.setProperty("--a11y-line-height", String(prefs.lineSpacing || 1.65));
      document.body.style.setProperty("--a11y-text-scale", String((prefs.textSize || 100) / 100));
    } catch {
      // Device storage can be blocked; the app still works with defaults.
    }
  }, []);

  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);
  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    setOffline(typeof navigator !== "undefined" && !navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [open]);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("schoolink-theme", next); } catch {}
    fetch("/api/preferences", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme: next }) }).catch(() => {});
  }

  const filtered = sections.map((s) => ({
    ...s,
    items: query ? s.items.filter((i) => i.label.toLowerCase().includes(query.toLowerCase())) : s.items,
  })).filter((s) => s.items.length);

  return (
    <div className="shell">
      <a href="#main-content" className="skip-link">Skip to content</a>
      {open ? <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(4,12,26,.5)", zIndex: 55 }} aria-hidden="true" /> : null}
      <aside className={`sidebar ${open ? "open" : ""}`} aria-label="Main navigation">
        <div className="sidebar-top">
          <Link href="/dashboard" className="brand">
            <span className="brand-mark">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round"><path d="M9.5 14.5 14.5 9.5" /><path d="M8 12 5 15a3.5 3.5 0 0 0 5 5l3-3" /><path d="m16 12 3-3a3.5 3.5 0 0 0-5-5l-3 3" /></svg>
            </span>
            <span>
              <span className="brand-name">Schoolink</span>
              <span className="brand-sub">School All in One Link</span>
            </span>
          </Link>
          <button className="icon-btn" style={{ marginLeft: "auto", color: "#c3d2e8" }} onClick={() => setOpen(false)} aria-label="Close navigation"><Icon name="close" /></button>
        </div>
        <div className="sidebar-search">
          <label htmlFor="nav-search" className="sr-only">Find an app</label>
          <input id="nav-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find an app…" autoComplete="off" />
        </div>
        <nav className="nav" aria-label="Schoolink applications">
          {filtered.map((section) => (
            <div key={section.title}>
              <div className="nav-section">{section.title}</div>
              {section.items.map((item) => (
                <Link key={item.href} href={item.href} className={`nav-item ${isActive(pathname, item.href) ? "active" : ""}`} aria-current={isActive(pathname, item.href) ? "page" : undefined}>
                  <Icon name={item.icon} />
                  <span>{item.label}</span>
                  {item.href === "/notifications" && unread > 0 ? <span className="nav-badge">{unread > 99 ? "99+" : unread}</span> : null}
                </Link>
              ))}
            </div>
          ))}
          {!filtered.length ? <p style={{ color: "#8fa8cc", fontSize: 12, padding: "10px" }}>No app matches “{query}”.</p> : null}
        </nav>
        <div className="sidebar-foot">
          <div style={{ marginBottom: 6 }}><strong>{accountLabel}</strong></div>
          {!verifiedMember ? <div style={{ marginBottom: 4 }}>School access: {user.membership_status === "pending" ? "pending approval" : user.membership_status === "rejected" ? "not approved" : "not connected"}</div> : null}
          <div>Schoolink V1 · Made By Anyel Gonzalez</div>
        </div>
      </aside>

      <div className="main">
        {offline ? <div className="offline-bar" role="status">You are offline. Open documents keep edits on this device and sync when the connection returns.</div> : null}
        <header className="topbar">
          <button className="icon-btn mobile-menu-btn" onClick={() => setOpen(true)} aria-label="Open navigation"><Icon name="menu" /></button>
          <div className="topbar-school">
            <span className="school-dot" style={{ background: user.school_color || "#2563eb" }} />
            <div style={{ minWidth: 0 }}>
              <strong>{accountLabel}</strong>
              <span> {ROLE_LABELS[user.role]}{!verifiedMember ? " · " : ""}{!verifiedMember ? (user.membership_status === "pending" ? "Membership pending" : "No school yet") : ""}</span>
            </div>
          </div>
          <form className="topbar-search" action="/search" role="search">
            <Icon name="search" />
            <input name="q" placeholder="Search Schoolink" aria-label="Search Schoolink" />
          </form>
          <div className="topbar-actions">
            <button className="icon-btn" onClick={toggleTheme} aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} title="Change theme">
              <Icon name={theme === "dark" ? "sun" : "moon"} />
            </button>
            <Link href="/notifications" className="icon-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}>
              <Icon name="bell" />
              {unread > 0 ? <span className="dot-badge">{unread > 9 ? "9+" : unread}</span> : null}
            </Link>
            <Link href="/settings" className="user-chip" aria-label="Account settings">
              <Avatar name={user.name} color={user.avatar_color} />
              <span className="user-chip-meta"><strong>{user.name}</strong><span>{ROLE_LABELS[user.role]}</span></span>
            </Link>
            <form action={signOutAction}>
              <button className="icon-btn" type="submit" aria-label="Sign out" title="Sign out"><Icon name="logout" /></button>
            </form>
          </div>
        </header>
        <main id="main-content" className="content">{children}</main>
      </div>
    </div>
  );
}
