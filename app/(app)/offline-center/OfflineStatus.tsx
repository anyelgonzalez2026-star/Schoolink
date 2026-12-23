"use client";

import { useEffect, useState } from "react";
import {
  listQueuedDrafts,
  syncQueuedDrafts,
  type DraftSyncResult,
  type QueuedDraft,
} from "@/lib/offline";

type Props = { serverTime: string };

function bytes(value: number | undefined): string {
  if (value == null || !Number.isFinite(value)) return "Unavailable";
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function when(value: number): string {
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function OfflineStatus({ serverTime }: Props) {
  const [online, setOnline] = useState(true);
  const [ready, setReady] = useState(false);
  const [serviceWorker, setServiceWorker] = useState<boolean | null>(null);
  const [storage, setStorage] = useState<{ usage?: number; quota?: number }>({});
  const [drafts, setDrafts] = useState<QueuedDraft[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState("");
  const [results, setResults] = useState<DraftSyncResult[]>([]);

  function refreshQueue() {
    try {
      setDrafts(listQueuedDrafts(window.localStorage));
    } catch {
      setMessage("This browser blocked local storage. Drafts cannot be shown or synced here.");
    }
  }

  useEffect(() => {
    setOnline(navigator.onLine);
    setReady(true);
    refreshQueue();
    setServiceWorker("serviceWorker" in navigator);
    if (navigator.storage?.estimate) {
      void navigator.storage.estimate().then((estimate) => {
        setStorage({ usage: estimate.usage, quota: estimate.quota });
      }).catch(() => {});
    }
    const onOnline = () => {
      setOnline(true);
      setMessage("The device is back online. Queued drafts can now be synced.");
    };
    const onOffline = () => {
      setOnline(false);
      setMessage("The device is offline. Drafts stay on this device until the connection returns.");
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  async function checkConnection() {
    if (!navigator.onLine) {
      setOnline(false);
      setMessage("The browser reports no network connection.");
      return;
    }
    try {
      const response = await fetch("/api/offline/status", { cache: "no-store" });
      if (!response.ok) throw new Error(`Server returned ${response.status}.`);
      setOnline(true);
      setMessage("The Schoolink server is reachable. Drafts can be synced.");
    } catch {
      setOnline(false);
      setMessage("The Schoolink server could not be reached. Keep drafts on this device and retry later.");
    }
  }

  async function syncNow() {
    if (!navigator.onLine) {
      setOnline(false);
      setMessage("The device is offline. Reconnect before syncing.");
      return;
    }
    setSyncing(true);
    setMessage("Syncing queued drafts…");
    try {
      const next = await syncQueuedDrafts(window.localStorage);
      setResults(next);
      refreshQueue();
      const synced = next.filter((item) => item.status === "synced").length;
      const failed = next.filter((item) => item.status === "failed").length;
      const stale = next.filter((item) => item.status === "stale").length;
      if (!next.length) setMessage("No drafts are queued on this device.");
      else if (failed) setMessage(`${synced} synced, ${failed} failed. Failed drafts stay on this device.`);
      else if (stale) setMessage(`${synced} synced. ${stale} newer edit${stale === 1 ? "" : "s"} still queued.`);
      else setMessage(`${synced} draft${synced === 1 ? "" : "s"} synced to Schoolink.`);
    } catch {
      setMessage("The sync request failed. Drafts stay on this device.");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="stack">
      <div className="card">
        <div className="card-body stack-sm">
          <div className="row-between wrap">
            <div>
              <div className="stat-label">Connection</div>
              <div className="row" style={{ gap: 8, marginTop: 4 }}>
                <span className={`badge ${online ? "badge-green" : "badge-amber"}`}>
                  {ready ? (online ? "Online" : "Offline") : "Checking…"}
                </span>
                <span className="small muted">Server time: {serverTime.slice(11, 19)} UTC</span>
              </div>
            </div>
            <button className="btn btn-sm" type="button" onClick={() => void checkConnection()}>Check connection</button>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            The browser connection check is a hint, not proof. Schoolink always reads and writes through Supabase when online.
          </p>
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-body stack-sm">
            <div className="stat-label">Device compatibility</div>
            <div className="row-between small"><span>Service worker</span><strong>{serviceWorker == null ? "Checking…" : serviceWorker ? "Supported" : "Not supported"}</strong></div>
            <div className="row-between small"><span>Local draft storage</span><strong>{drafts.length ? `${drafts.length} queued` : "Ready"}</strong></div>
            <div className="row-between small"><span>Storage used</span><strong>{bytes(storage.usage)}</strong></div>
            <div className="row-between small"><span>Storage available</span><strong>{bytes(storage.quota)}</strong></div>
            <p className="tiny muted" style={{ margin: 0 }}>Drafts stay in this browser profile. Clearing site data removes them. This is not a cross-device sync queue.</p>
          </div>
        </div>
        <div className="card">
          <div className="card-body stack-sm">
            <div className="stat-label">Queued Docs drafts</div>
            <div className="row-between">
              <strong style={{ fontSize: 28 }}>{drafts.length}</strong>
              <button className="btn btn-primary btn-sm" type="button" onClick={() => void syncNow()} disabled={syncing || !online}>
                {syncing ? "Syncing…" : "Sync queued drafts"}
              </button>
            </div>
            <p className="tiny muted" style={{ margin: 0 }}>Sync sends each queued revision to the existing authorized Docs save endpoint. A server check still applies.</p>
            <button className="btn btn-sm" type="button" onClick={() => { refreshQueue(); setMessage("Queue refreshed from this device."); }}>Refresh queue</button>
          </div>
        </div>
      </div>

      {message ? <div className={`alert ${online ? "alert-info" : "alert-warn"}`} role="status">{message}</div> : null}

      <div className="card">
        <div className="card-body">
          {drafts.length ? (
            <div className="stack-sm">
              {drafts.map((draft) => (
                <div key={draft.id} className="row-between small" style={{ gap: 10, alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0 }}>
                    <strong className="truncate" style={{ display: "block" }}>{draft.title || "Untitled document"}</strong>
                    <span className="tiny muted">Saved on this device {when(draft.savedAt)}</span>
                  </div>
                  <span className="badge badge-amber">Queued</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="stack-sm">
              <strong className="small">No queued drafts on this device.</strong>
              <p className="small muted" style={{ margin: 0 }}>Open a Docs document and edit it while offline. The draft will appear here after a failed network save.</p>
            </div>
          )}
          {results.length ? (
            <div className="stack-sm" style={{ marginTop: 14 }}>
              <div className="divider" />
              {results.map((item) => (
                <div key={`${item.id}-${item.status}`} className="row-between small">
                  <span className="truncate">{item.title || item.id}</span>
                  <span className={`badge ${item.status === "synced" ? "badge-green" : item.status === "stale" ? "badge-blue" : "badge-red"}`}>{item.status}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      <div className="alert alert-info">
        <strong>Privacy:</strong> authenticated Schoolink pages and API responses are never cached by the service worker. Only the public offline fallback and static build assets are cached.
      </div>
    </div>
  );
}
