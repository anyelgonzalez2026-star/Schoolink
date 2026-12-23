export const metadata = { title: "Offline" };

export default function OfflinePage() {
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "#f3f6fb", fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif" }}>
      <div style={{ width: "100%", maxWidth: 440, background: "#fff", border: "1px solid #e2e8f0", borderRadius: 16, padding: 30, textAlign: "center", boxShadow: "0 24px 60px -30px rgba(15,23,42,.35)" }}>
        <div aria-hidden="true" style={{ width: 48, height: 48, borderRadius: 14, background: "#fff4e5", color: "#b45309", display: "grid", placeItems: "center", margin: "0 auto 14px", fontSize: 24, fontWeight: 700 }}>!</div>
        <h1 style={{ margin: 0, fontSize: 24, color: "#0f172a" }}>You are offline</h1>
        <p style={{ margin: "8px 0 20px", color: "#475569", fontSize: 14, lineHeight: 1.6 }}>
          Schoolink cannot reach the network. Open Docs documents keep the latest edit on this device. Reconnect, then open the offline center to review and sync a queued draft.
        </p>
        <a href="/dashboard" style={{ display: "inline-block", background: "#2563eb", color: "#fff", borderRadius: 9, padding: "10px 16px", fontWeight: 650, textDecoration: "none" }}>Try again</a>
        <a href="/offline-center" style={{ display: "block", marginTop: 12, color: "#2563eb", fontSize: 13, fontWeight: 600, textDecoration: "none" }}>Open offline center when online</a>
        <p style={{ margin: "22px 0 0", color: "#64748b", fontSize: 11 }}>Schoolink V1 · Made By Anyel Gonzalez</p>
      </div>
    </main>
  );
}
