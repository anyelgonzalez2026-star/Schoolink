"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";

export function CameraPreview() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [status, setStatus] = useState<"idle" | "starting" | "live" | "error">("idle");
  const [error, setError] = useState("");
  const [micOn, setMicOn] = useState(true);
  const [sharing, setSharing] = useState(false);

  function stopTracks() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setSharing(false);
    setStatus("idle");
  }

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser does not support camera access.");
      setStatus("error");
      return;
    }
    setStatus("starting");
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 } }, audio: true });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setMicOn(true);
      setStatus("live");
    } catch {
      setError("Camera or microphone permission was not granted. Check the browser permission for this site.");
      setStatus("error");
    }
  }

  async function shareScreen() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError("Screen sharing is not supported in this browser.");
      return;
    }
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = display;
      if (videoRef.current) {
        videoRef.current.srcObject = display;
        await videoRef.current.play().catch(() => {});
      }
      display.getVideoTracks()[0]?.addEventListener("ended", () => stopTracks());
      setSharing(true);
      setStatus("live");
    } catch {
      setError("Screen sharing was cancelled or blocked.");
    }
  }

  function toggleMic() {
    const audio = streamRef.current?.getAudioTracks() || [];
    const next = !micOn;
    audio.forEach((t) => { t.enabled = next; });
    setMicOn(next);
  }

  return (
    <div className="card" style={{ overflow: "hidden" }}>
      <div style={{ position: "relative", background: "#071426", aspectRatio: "16/9", display: "grid", placeItems: "center" }}>
        <video ref={videoRef} muted playsInline style={{ width: "100%", height: "100%", objectFit: "cover", display: status === "live" ? "block" : "none" }} />
        {status !== "live" ? (
          <div className="center" style={{ color: "#b9cbe4", padding: 24 }}>
            <div className="empty-icon" style={{ background: "rgba(255,255,255,.08)", borderColor: "rgba(255,255,255,.16)", color: "#cfe0f5", margin: "0 auto 10px" }}>
              <Icon name={status === "error" ? "warning" : "camera"} size={20} />
            </div>
            <strong style={{ color: "#fff", fontSize: 13 }}>{status === "error" ? "Camera unavailable" : "Your camera preview"}</strong>
            <p style={{ fontSize: 11.5, margin: "4px 0 0" }}>Local preview only. Other participants cannot see this stream.</p>
            {error ? <p style={{ fontSize: 11, color: "#fecaca", marginTop: 6 }}>{error}</p> : null}
          </div>
        ) : (
          <span className="badge" style={{ position: "absolute", top: 10, left: 10, background: "rgba(0,0,0,.55)", color: "#fff", borderColor: "transparent" }}>
            <span className="dot" style={{ background: "#22c55e" }} /> {sharing ? "Screen preview" : "Camera preview"}
          </span>
        )}
      </div>
      <div className="row wrap" style={{ padding: 10, gap: 6 }}>
        {status === "live" ? (
          <>
            <button className="btn btn-sm" type="button" onClick={toggleMic}><Icon name={micOn ? "volume" : "mic"} /> {micOn ? "Mute" : "Unmute"}</button>
            <button className="btn btn-sm" type="button" onClick={shareScreen}><Icon name="screen" /> {sharing ? "Share again" : "Share screen"}</button>
            <button className="btn btn-sm btn-danger" type="button" onClick={stopTracks}>Stop preview</button>
          </>
        ) : (
          <button className="btn btn-sm btn-primary" type="button" onClick={start} disabled={status === "starting"}>
            <Icon name="camera" /> {status === "starting" ? "Starting…" : "Start camera & mic"}
          </button>
        )}
        <span className="tiny muted" style={{ marginLeft: "auto" }}>Nothing is transmitted to other people.</span>
      </div>
    </div>
  );
}
