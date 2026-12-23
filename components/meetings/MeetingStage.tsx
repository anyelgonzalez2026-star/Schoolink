"use client";

import { useEffect, useRef, useState } from "react";
import { saveMeetingTranscript } from "@/app/actions/meetings";
import { Icon } from "@/components/icons";

type SpeechResultEvent = {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};
type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export function MeetingStage({
  meetingId,
  muteOnEntry,
  captionsEnabled,
}: {
  meetingId: string;
  muteOnEntry: boolean;
  captionsEnabled: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const [status, setStatus] = useState<"idle" | "starting" | "live" | "error">("idle");
  const [error, setError] = useState("");
  const [micOn, setMicOn] = useState(true);
  const [cameraOn, setCameraOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [listening, setListening] = useState(false);
  const [captionError, setCaptionError] = useState("");
  const [transcript, setTranscript] = useState("");
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);

  function attach(stream: MediaStream | null) {
    if (videoRef.current) videoRef.current.srcObject = stream;
  }

  function stopRecognition() {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    setListening(false);
  }

  function stopAll() {
    stopRecognition();
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    screenStreamRef.current = null;
    attach(null);
    setSharing(false);
    setStatus("idle");
    setCameraOn(true);
    setMicOn(true);
  }

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      screenStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  async function startMedia() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser does not support camera access.");
      setStatus("error");
      return;
    }
    setStatus("starting");
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 } },
        audio: true,
      });
      cameraStreamRef.current = stream;
      const audio = stream.getAudioTracks();
      audio.forEach((track) => { track.enabled = !muteOnEntry; });
      setMicOn(!muteOnEntry);
      setCameraOn(stream.getVideoTracks().length > 0);
      attach(stream);
      await videoRef.current?.play().catch(() => {});
      setStatus("live");
    } catch {
      setError("Camera or microphone permission was not granted. Check the browser permission for this site.");
      setStatus("error");
    }
  }

  function toggleMic() {
    const audio = (cameraStreamRef.current?.getAudioTracks() || []).concat(screenStreamRef.current?.getAudioTracks() || []);
    if (!audio.length) {
      setError("Start the camera and microphone first.");
      return;
    }
    const next = !micOn;
    audio.forEach((track) => { track.enabled = next; });
    setMicOn(next);
  }

  function toggleCamera() {
    const video = cameraStreamRef.current?.getVideoTracks() || [];
    if (!video.length) {
      setError("Start the camera and microphone first.");
      return;
    }
    const next = !cameraOn;
    video.forEach((track) => { track.enabled = next; });
    setCameraOn(next);
  }

  async function shareScreen() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError("Screen sharing is not supported in this browser.");
      return;
    }
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
      screenStreamRef.current?.getTracks().forEach((track) => track.stop());
      screenStreamRef.current = display;
      attach(display);
      await videoRef.current?.play().catch(() => {});
      setSharing(true);
      setStatus("live");
      display.getVideoTracks()[0]?.addEventListener("ended", () => {
        screenStreamRef.current?.getTracks().forEach((track) => track.stop());
        screenStreamRef.current = null;
        attach(cameraStreamRef.current);
        setSharing(false);
      });
    } catch {
      setError("Screen sharing was cancelled or blocked.");
    }
  }

  function startCaptions() {
    if (!captionsEnabled) return;
    const scope = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Recognition = scope.SpeechRecognition || scope.webkitSpeechRecognition;
    if (!Recognition) {
      setCaptionError("This browser does not support live speech recognition. No transcript is being captured or claimed.");
      return;
    }
    setCaptionError("");
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = document.documentElement.lang || "en-US";
    recognition.onresult = (event) => {
      let finalText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result?.isFinal) finalText += `${result[0].transcript} `;
      }
      if (finalText.trim()) setTranscript((current) => `${current}${finalText.trim()} `);
    };
    recognition.onerror = () => {
      setListening(false);
      setCaptionError("Speech recognition stopped. Check microphone permission and try again.");
    };
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      setCaptionError("Speech recognition could not start. Check microphone permission and try again.");
    }
  }

  function toggleCaptions() {
    if (listening) {
      stopRecognition();
      return;
    }
    startCaptions();
  }

  async function saveTranscript() {
    setSaving(true);
    setSaved("");
    const result = await saveMeetingTranscript(meetingId, transcript);
    setSaving(false);
    if (!result.ok) {
      setCaptionError(result.error || "Could not save the transcript.");
      return;
    }
    setSaved("Transcript saved to the meeting record.");
  }

  return (
    <div className="card" style={{ overflow: "hidden" }}>
      <div style={{ position: "relative", background: "#071426", aspectRatio: "16/9", display: "grid", placeItems: "center" }}>
        <video
          ref={videoRef}
          muted
          playsInline
          aria-label="Local camera or screen preview"
          style={{ width: "100%", height: "100%", objectFit: "cover", display: status === "live" ? "block" : "none" }}
        />
        {status !== "live" ? (
          <div className="center" style={{ color: "#b9cbe4", padding: 24 }}>
            <div className="empty-icon" style={{ background: "rgba(255,255,255,.08)", borderColor: "rgba(255,255,255,.16)", color: "#cfe0f5", margin: "0 auto 10px" }}>
              <Icon name={status === "error" ? "warning" : "camera"} size={20} />
            </div>
            <strong style={{ color: "#fff", fontSize: 13 }}>{status === "error" ? "Camera unavailable" : "Your media preview"}</strong>
            <p style={{ fontSize: 11.5, margin: "4px 0 0" }}>Local only. Other participants cannot see or hear this stream.</p>
            {error ? <p style={{ fontSize: 11, color: "#fecaca", marginTop: 6 }}>{error}</p> : null}
          </div>
        ) : (
          <span className="badge" style={{ position: "absolute", top: 10, left: 10, background: "rgba(0,0,0,.55)", color: "#fff", borderColor: "transparent" }}>
            <span className="dot" style={{ background: sharing ? "#3b82f6" : "#22c55e" }} /> {sharing ? "Screen preview · local" : "Camera preview · local"}
          </span>
        )}
      </div>
      <div className="row wrap" style={{ padding: 10, gap: 6 }}>
        {status === "live" ? (
          <>
            <button className="btn btn-sm" type="button" onClick={toggleMic} aria-pressed={micOn}>
              <Icon name={micOn ? "volume" : "mic"} /> {micOn ? "Mute" : "Unmute"}
            </button>
            <button className="btn btn-sm" type="button" onClick={toggleCamera} aria-pressed={cameraOn}>
              <Icon name="camera" /> {cameraOn ? "Camera off" : "Camera on"}
            </button>
            <button className="btn btn-sm" type="button" onClick={shareScreen}>
              <Icon name="screen" /> {sharing ? "Share another screen" : "Share screen"}
            </button>
            {captionsEnabled ? (
              <button className={`btn btn-sm ${listening ? "btn-primary" : ""}`} type="button" onClick={toggleCaptions} aria-pressed={listening}>
                <Icon name="comment" /> {listening ? "Stop captions" : "Start captions"}
              </button>
            ) : null}
            <button className="btn btn-sm btn-danger" type="button" onClick={stopAll}>Stop preview</button>
          </>
        ) : (
          <button className="btn btn-sm btn-primary" type="button" onClick={startMedia} disabled={status === "starting"}>
            <Icon name="camera" /> {status === "starting" ? "Starting…" : "Start camera & mic"}
          </button>
        )}
        <span className="tiny muted" style={{ marginLeft: "auto" }}>
          Local preview only · nothing is transmitted to other people
        </span>
      </div>
      {muteOnEntry && status === "live" ? (
        <div className="tiny muted" style={{ padding: "0 12px 10px" }}>The host requested microphones muted on entry. Use Unmute when you are ready.</div>
      ) : null}

      {captionsEnabled ? (
        <div style={{ borderTop: "1px solid var(--line)", padding: 12 }}>
          <div className="row-between">
            <div>
              <strong className="small">Live captions & transcript</strong>
              <div className="tiny muted">Browser speech recognition runs on this device. The school does not receive audio. Save only if you choose.</div>
            </div>
            <BadgeLike active={listening}>{listening ? "Listening" : "Off"}</BadgeLike>
          </div>
          {captionError ? <div className="alert alert-warn tiny" style={{ marginTop: 8 }}>{captionError}</div> : null}
          <div
            className="small"
            aria-live="polite"
            style={{ marginTop: 8, minHeight: 54, padding: 10, border: "1px solid var(--line)", borderRadius: 8, background: "var(--surface-2)", whiteSpace: "pre-wrap" }}
          >
            {transcript || "Captions appear here after you start them. They are not generated when the browser has no speech recognition."}
          </div>
          <div className="row wrap" style={{ marginTop: 8 }}>
            <button className="btn btn-sm" type="button" onClick={saveTranscript} disabled={!transcript.trim() || saving}>
              <Icon name="save" /> {saving ? "Saving…" : "Save transcript"}
            </button>
            <button className="btn btn-sm btn-ghost" type="button" onClick={() => setTranscript("")} disabled={!transcript}>
              Clear
            </button>
            {saved ? <span className="tiny" style={{ color: "var(--green)" }}>{saved}</span> : null}
          </div>
        </div>
      ) : (
        <div className="card-foot tiny muted">The host has turned off captions for this meeting.</div>
      )}
    </div>
  );
}

function BadgeLike({ active, children }: { active: boolean; children: React.ReactNode }) {
  return <span className={`badge ${active ? "badge-green" : ""}`}>{children}</span>;
}
