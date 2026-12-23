"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { Badge } from "@/components/ui";

const ACCESSIBILITY_KEY = "schoolink.accessibility.v1";
const PROFILE_KEY = "schoolink.learning-profile.v1";

type RecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

type AccommodationProfile = {
  extraTime: boolean;
  breaks: boolean;
  captions: boolean;
  printedNotes: boolean;
  quietRoom: boolean;
  reader: boolean;
  scribe: boolean;
  largePrint: boolean;
  note: string;
};

const EMPTY_PROFILE: AccommodationProfile = {
  extraTime: false,
  breaks: false,
  captions: false,
  printedNotes: false,
  quietRoom: false,
  reader: false,
  scribe: false,
  largePrint: false,
  note: "",
};

const PROFILE_OPTIONS: Array<{ key: keyof Omit<AccommodationProfile, "note">; label: string; detail: string }> = [
  { key: "extraTime", label: "Extra time", detail: "More time for reading and tests" },
  { key: "breaks", label: "Movement breaks", detail: "Short breaks during long tasks" },
  { key: "captions", label: "Captions", detail: "Text for video and live audio when available" },
  { key: "printedNotes", label: "Printed notes", detail: "A paper copy of key material" },
  { key: "quietRoom", label: "Quiet space", detail: "A lower-distraction place to work" },
  { key: "reader", label: "Reader", detail: "A person or device reads text aloud" },
  { key: "scribe", label: "Scribe", detail: "A person writes dictated answers" },
  { key: "largePrint", label: "Large print", detail: "Larger text and wider spacing on paper" },
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[character] as string));
}

function selectedSupports(profile: AccommodationProfile): string[] {
  return PROFILE_OPTIONS.filter((option) => profile[option.key]).map((option) => option.label);
}

export function SpecialLearningTools({ studentName = "Student" }: { studentName?: string }) {
  const [text, setText] = useState("Reading support makes learning accessible. You can listen to this text, change how it looks, or dictate your own writing.");
  const [rate, setRate] = useState(0.95);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [recognitionAvailable, setRecognitionAvailable] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [paused, setPaused] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceName, setVoiceName] = useState("");
  const [size, setSize] = useState(19);
  const [spacing, setSpacing] = useState(1.8);
  const [font, setFont] = useState("default");
  const [width, setWidth] = useState(720);
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [sttError, setSttError] = useState("");
  const [readingNote, setReadingNote] = useState("");
  const [ttsError, setTtsError] = useState("");
  const [profile, setProfile] = useState<AccommodationProfile>(EMPTY_PROFILE);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileStatus, setProfileStatus] = useState("");
  const recog = useRef<RecognitionLike | null>(null);
  const transcriptBase = useRef("");

  const recognitionConstructor = typeof window !== "undefined"
    ? ((window as unknown as { SpeechRecognition?: new () => RecognitionLike }).SpeechRecognition
      || (window as unknown as { webkitSpeechRecognition?: new () => RecognitionLike }).webkitSpeechRecognition)
    : undefined;

  useEffect(() => {
    setSpeechSupported(Boolean(window.speechSynthesis) && typeof SpeechSynthesisUtterance !== "undefined");
    setRecognitionAvailable(Boolean(recognitionConstructor));
  }, [recognitionConstructor]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(ACCESSIBILITY_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as { textSize?: number; lineSpacing?: number; wideFont?: boolean };
        if (typeof saved.textSize === "number") setSize(clamp(Math.round(19 * saved.textSize / 100), 14, 30));
        if (typeof saved.lineSpacing === "number") setSpacing(clamp(saved.lineSpacing, 1.3, 2.3));
        if (saved.wideFont) setFont("wide");
      }
    } catch {
      // A blocked device store does not stop the practice tools.
    }
    try {
      const raw = window.localStorage.getItem(PROFILE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<AccommodationProfile>;
        setProfile({ ...EMPTY_PROFILE, ...saved, note: typeof saved.note === "string" ? saved.note : "" });
      }
    } catch {
      // Use the empty profile when storage is unavailable.
    }
    setProfileLoaded(true);
  }, []);

  useEffect(() => {
    if (!profileLoaded) return;
    try {
      window.localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    } catch {
      // The profile remains usable for this visit even when storage is blocked.
    }
  }, [profile, profileLoaded]);

  useEffect(() => {
    if (!speechSupported) return;
    const load = () => {
      const next = window.speechSynthesis.getVoices();
      setVoices(next);
      setVoiceName((current) => current || next[0]?.name || "");
    };
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", load);
      window.speechSynthesis.cancel();
    };
  }, [speechSupported]);

  useEffect(() => () => {
    recog.current?.stop();
  }, []);

  function stop() {
    if (speechSupported) window.speechSynthesis.cancel();
    setSpeaking(false);
    setPaused(false);
  }

  function speak(source = text) {
    if (!speechSupported || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
      setTtsError("This browser does not support text-to-speech. Use your device screen reader instead.");
      return;
    }
    if (!source.trim()) {
      setTtsError("Add or select some text first.");
      return;
    }
    if (speaking) {
      stop();
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(source);
    utterance.rate = rate;
    utterance.lang = "en-US";
    const voice = voices.find((entry) => entry.name === voiceName);
    if (voice) utterance.voice = voice;
    utterance.onend = () => { setSpeaking(false); setPaused(false); };
    utterance.onerror = () => { setSpeaking(false); setPaused(false); };
    setTtsError("");
    window.speechSynthesis.speak(utterance);
    setSpeaking(true);
    setPaused(false);
  }

  function togglePause() {
    if (!speechSupported || !speaking) return;
    if (paused) {
      window.speechSynthesis.resume();
      setPaused(false);
    } else {
      window.speechSynthesis.pause();
      setPaused(true);
    }
  }

  function toggleSpeech() {
    setSttError("");
    if (listening) {
      recog.current?.stop();
      setListening(false);
      return;
    }
    if (!recognitionConstructor) {
      setSttError("Speech input is not supported in this browser. You can type your response instead.");
      return;
    }
    const recognizer = new recognitionConstructor();
    recognizer.lang = "en-US";
    recognizer.continuous = true;
    recognizer.interimResults = true;
    transcriptBase.current = transcript.trim();
    recognizer.onresult = (event) => {
      let chunk = "";
      for (let index = 0; index < event.results.length; index += 1) {
        const alternative = event.results[index][0];
        if (alternative) chunk += `${alternative.transcript} `;
      }
      const spoken = chunk.trim();
      setTranscript(spoken ? `${transcriptBase.current}${transcriptBase.current ? " " : ""}${spoken}` : transcriptBase.current);
    };
    recognizer.onerror = (event) => {
      setSttError(event.error === "not-allowed"
        ? "Microphone permission was denied. Allow the microphone or type instead."
        : "Speech input stopped. Check your microphone and try again.");
      setListening(false);
    };
    recognizer.onend = () => setListening(false);
    recog.current = recognizer;
    try {
      recognizer.start();
      setListening(true);
    } catch {
      setSttError("Speech input could not start. Check microphone permission and try again.");
      setListening(false);
    }
  }

  function readMainAccessibilitySettings() {
    try {
      const raw = window.localStorage.getItem(ACCESSIBILITY_KEY);
      if (!raw) {
        setReadingNote("No saved Accessibility settings were found. Set them on the Accessibility page first.");
        return;
      }
      const saved = JSON.parse(raw) as { textSize?: number; lineSpacing?: number; wideFont?: boolean };
      if (typeof saved.textSize === "number") setSize(clamp(Math.round(19 * saved.textSize / 100), 14, 30));
      if (typeof saved.lineSpacing === "number") setSpacing(clamp(saved.lineSpacing, 1.3, 2.3));
      setFont(saved.wideFont ? "wide" : "default");
      setReadingNote("Loaded your saved Accessibility reading settings.");
    } catch {
      setReadingNote("Your saved settings could not be read in this browser.");
    }
  }

  function saveMainAccessibilitySettings() {
    try {
      const raw = window.localStorage.getItem(ACCESSIBILITY_KEY);
      const current = raw ? JSON.parse(raw) as Record<string, unknown> : {};
      window.localStorage.setItem(ACCESSIBILITY_KEY, JSON.stringify({
        ...current,
        textSize: clamp(Math.round((size / 19) * 100), 90, 160),
        lineSpacing: spacing,
        wideFont: font === "wide",
      }));
      setReadingNote("Saved for the Accessibility page and this practice view on this device.");
    } catch {
      setReadingNote("This browser blocked device storage. The reading view still works for this visit.");
    }
  }

  function updateProfile<K extends keyof AccommodationProfile>(key: K, value: AccommodationProfile[K]) {
    setProfile((current) => ({ ...current, [key]: value }));
    setProfileStatus("");
  }

  function saveProfile() {
    try {
      window.localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
      setProfileStatus("Saved on this device. This is not the school's official accommodation record.");
    } catch {
      setProfileStatus("This browser blocked device storage. Print the summary instead.");
    }
  }

  function clearProfile() {
    setProfile(EMPTY_PROFILE);
    try {
      window.localStorage.removeItem(PROFILE_KEY);
    } catch {
      // Ignore blocked storage.
    }
    setProfileStatus("Profile cleared from this device.");
  }

  function printProfile() {
    const supports = selectedSupports(profile);
    const printWindow = window.open("", "_blank", "width=760,height=900");
    if (!printWindow) {
      setProfileStatus("Allow pop-ups to print the summary, or copy the details into a document.");
      return;
    }
    const date = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
    printWindow.document.write(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Learning profile — ${escapeHtml(studentName)}</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 680px; margin: 32px auto; padding: 0 24px; color: #0f172a; line-height: 1.6; }
  h1 { font-size: 1.6rem; margin-bottom: 4px; }
  h2 { font-size: 1.1rem; margin-top: 1.7rem; }
  .meta { color: #475569; font-size: 0.9rem; }
  ul { padding-left: 1.3rem; }
  li { margin-bottom: 0.4rem; }
  .note { border-left: 4px solid #2563eb; padding: 8px 12px; background: #f1f5f9; white-space: pre-wrap; }
  footer { margin-top: 2rem; border-top: 1px solid #cbd5e1; padding-top: 0.8rem; color: #64748b; font-size: 0.8rem; }
</style>
</head>
<body>
<h1>My learning profile</h1>
<p class="meta">${escapeHtml(studentName)} · ${escapeHtml(date)}</p>
<p>This is a device profile made by the learner. It is not the school's official accommodation record. School staff manage official supports privately.</p>
<h2>Supports I use</h2>
${supports.length ? `<ul>${supports.map((support) => `<li>${escapeHtml(support)}</li>`).join("")}</ul>` : "<p>No supports selected.</p>"}
<h2>My notes</h2>
<p class="note">${escapeHtml(profile.note.trim()) || "No notes added."}</p>
<h2>How staff can help</h2>
<p>Ask the school team to review these supports against the school plan. Official accommodations stay private and are not shown as labels.</p>
<footer>Made By Anyel Gonzalez · Schoolink V1</footer>
</body>
</html>`);
    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => printWindow.print(), 200);
    setProfileStatus("Printable summary opened. Choose Print or Save as PDF.");
  }

  const fontFamily = font === "serif"
    ? "Georgia, 'Times New Roman', serif"
    : font === "mono"
      ? "ui-monospace, Menlo, monospace"
      : font === "wide"
        ? "\"Trebuchet MS\", Verdana, Tahoma, sans-serif"
        : "var(--font)";
  const supports = selectedSupports(profile);

  return (
    <div className="stack">
      <div className="grid grid-wide">
        <div className="stack">
          <div className="card card-pad">
            <div className="row-between wrap">
              <div><h3 style={{ fontSize: 15 }}>Reading view</h3><p className="tiny muted">Change text size, spacing, font, and line width.</p></div>
              <Badge tone="blue">Your choice</Badge>
            </div>
            <div className="row wrap mt-2" style={{ gap: 10 }}>
              <button className="btn btn-sm" type="button" onClick={() => setSize((current) => Math.max(14, current - 1))} aria-label="Decrease text size">A−</button>
              <span className="tiny muted">{size}px</span>
              <button className="btn btn-sm" type="button" onClick={() => setSize((current) => Math.min(30, current + 1))} aria-label="Increase text size">A+</button>
              <select value={font} onChange={(event) => setFont(event.target.value)} aria-label="Font" style={{ width: 170 }}>
                <option value="default">Sans serif</option><option value="wide">Wide, simple font</option><option value="serif">Serif</option><option value="mono">Monospace</option>
              </select>
              <select value={width} onChange={(event) => setWidth(Number(event.target.value))} aria-label="Line width" style={{ width: 150 }}>
                <option value={620}>Narrow lines</option><option value={720}>Medium lines</option><option value={900}>Wide lines</option>
              </select>
            </div>
            <div className="row wrap mt-1" style={{ gap: 10 }}>
              <label htmlFor="learning-line-space" className="tiny muted">Line spacing</label>
              <input id="learning-line-space" type="range" min="1.3" max="2.6" step="0.1" value={spacing} onChange={(event) => setSpacing(Number(event.target.value))} style={{ maxWidth: 220 }} />
              <button className="btn btn-sm" type="button" onClick={() => speak(text)}><Icon name="volume" /> {speaking ? "Stop" : "Listen to this view"}</button>
              {speaking ? <button className="btn btn-sm" type="button" onClick={togglePause}>{paused ? "Resume" : "Pause"}</button> : null}
            </div>
            <div style={{ maxWidth: width, width: "100%", marginTop: 16, background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 10, padding: 20, fontSize: size, lineHeight: spacing, fontFamily, letterSpacing: font === "wide" ? "0.025em" : undefined, wordSpacing: font === "wide" ? "0.08em" : undefined }}>
              <p style={{ margin: 0 }}>{text}</p>
            </div>
            <div className="row wrap mt-2">
              <button className="btn btn-sm" type="button" onClick={readMainAccessibilitySettings}><Icon name="refresh" /> Use Accessibility settings</button>
              <button className="btn btn-sm" type="button" onClick={saveMainAccessibilitySettings}><Icon name="save" /> Save this reading view</button>
            </div>
            {readingNote ? <p className="hint" role="status">{readingNote}</p> : null}
            <p className="hint">These are personal reading choices. They are not a diagnosis and are separate from official school accommodations.</p>
          </div>

          <div className="card card-pad">
            <h3 style={{ fontSize: 15 }}>Write with your voice</h3>
            <p className="tiny muted">Uses your browser&apos;s speech recognition. Schoolink does not receive or store audio. Your browser or its speech provider may process the microphone input.</p>
            <div className="row wrap mt-2">
              <button className={`btn ${listening ? "btn-danger" : "btn-primary"}`} type="button" onClick={toggleSpeech} disabled={!recognitionAvailable}>
                <Icon name="mic" /> {listening ? "Stop listening" : "Start speech to text"}
              </button>
              <button className="btn btn-sm" type="button" onClick={() => setTranscript("")}>Clear</button>
              <span className="tiny muted" role="status" aria-live="polite">{listening ? "Listening…" : "Ready"}</span>
            </div>
            {!recognitionAvailable ? <div className="alert alert-info mt-2">Speech input is not supported in this browser. You can type in the transcript box instead.</div> : null}
            {sttError ? <div className="alert alert-warn mt-2" role="alert">{sttError}</div> : null}
            <label htmlFor="transcript" className="label mt-1">Transcript</label>
            <textarea id="transcript" rows={4} value={transcript} onChange={(event) => setTranscript(event.target.value)} placeholder="Your spoken words appear here. You can edit them." />
            <div className="row-between">
              <span className="tiny muted">Check the words before you use them.</span>
              <button className="btn btn-sm" type="button" onClick={() => { setText((current) => `${current}\n\n${transcript}`.trim()); setTranscript(""); }} disabled={!transcript.trim()}>Add to reading view</button>
            </div>
          </div>
        </div>

        <div className="stack">
          <div className="card card-pad">
            <h3 style={{ fontSize: 13, marginBottom: 8 }}>Text to speech</h3>
            <div className="field"><label htmlFor="tts-text">Read this text</label><textarea id="tts-text" rows={5} value={text} onChange={(event) => setText(event.target.value)} /></div>
            <div className="form-grid">
              <div><label htmlFor="tts-rate">Speed: {rate.toFixed(2)}×</label><input id="tts-rate" type="range" min="0.5" max="1.8" step="0.05" value={rate} onChange={(event) => setRate(Number(event.target.value))} /></div>
              <div><label htmlFor="tts-voice">Voice</label><select id="tts-voice" value={voiceName} onChange={(event) => setVoiceName(event.target.value)}>{!voices.length ? <option value="">Device default</option> : null}{voices.map((voice) => <option key={voice.name} value={voice.name}>{voice.name} ({voice.lang})</option>)}</select></div>
            </div>
            <button className="btn btn-primary btn-block" type="button" onClick={() => speak()}><Icon name="volume" /> {speaking ? "Stop reading" : "Read aloud"}</button>
            <div className="row center" style={{ marginTop: 8 }}>
              <button className="btn btn-sm" type="button" onClick={togglePause} disabled={!speaking}>{paused ? "Resume" : "Pause"}</button>
              <span className="tiny muted" role="status" aria-live="polite">{speaking ? (paused ? "Paused." : "Reading aloud.") : "Speech ready."}</span>
            </div>
            {!speechSupported ? <div className="alert alert-warn mt-2" role="status">This browser has no text-to-speech engine. Use your device screen reader instead.</div> : null}
            {ttsError ? <div className="alert alert-warn mt-2" role="alert">{ttsError}</div> : null}
          </div>

          <div className="card card-pad">
            <h3 style={{ fontSize: 13, marginBottom: 6 }}>Built-in supports</h3>
            <div className="stack-sm small">
              <div className="row-between"><span>Keyboard navigation</span><Badge tone="green">On</Badge></div>
              <div className="row-between"><span>Visible focus</span><Badge tone="green">On</Badge></div>
              <div className="row-between"><span>Reduce motion</span><span>Accessibility page</span></div>
              <div className="row-between"><span>Text to speech</span><span>Device voices</span></div>
              <div className="row-between"><span>Speech to text</span><span>Browser support</span></div>
              <div className="row-between"><span>Meeting captions</span><span>External provider needed</span></div>
            </div>
            <a className="btn btn-sm btn-block mt-2" href="/accessibility">Open all accessibility controls</a>
          </div>
        </div>
      </div>

      <div className="card card-pad" id="learning-profile">
        <div className="row-between wrap">
          <div>
            <h3 style={{ fontSize: 15 }}>My learning profile</h3>
            <p className="tiny muted" style={{ margin: "3px 0 0" }}>Choose supports you want to discuss with your school team. Saved on this device only.</p>
          </div>
          <Badge tone="purple">Private device profile</Badge>
        </div>
        <div className="alert alert-info mt-2">
          Official accommodations are managed privately by authorized staff. This profile does not change assessment settings or label you. It helps you explain what you need.
        </div>
        <div className="grid grid-2 mt-2" style={{ gap: 10 }}>
          {PROFILE_OPTIONS.map((option) => (
            <label key={option.key} className="check" style={{ alignItems: "flex-start" }}>
              <input type="checkbox" checked={profile[option.key]} onChange={(event) => updateProfile(option.key, event.target.checked)} />
              <span><strong>{option.label}</strong><span className="tiny muted" style={{ display: "block" }}>{option.detail}</span></span>
            </label>
          ))}
        </div>
        <div className="field mt-2">
          <label htmlFor="learning-profile-note">Notes for your school team (optional)</label>
          <textarea id="learning-profile-note" rows={3} maxLength={1000} value={profile.note} onChange={(event) => updateProfile("note", event.target.value)} placeholder="What helps you learn best? Add examples, not a diagnosis." />
        </div>
        <div className="row wrap mt-2">
          <button className="btn btn-primary" type="button" onClick={saveProfile}><Icon name="save" /> Save profile</button>
          <button className="btn" type="button" onClick={printProfile}><Icon name="download" /> Print summary</button>
          <button className="btn btn-sm" type="button" onClick={clearProfile}>Clear</button>
          <span className="tiny muted" role="status" aria-live="polite">{profileLoaded ? profileStatus : "Loading…"}</span>
        </div>
        <div className="a11y-print-summary mt-2" style={{ border: "1px dashed var(--line-strong)", borderRadius: 10, padding: 14, background: "var(--surface-2)" }}>
          <strong className="small">Summary: {studentName}</strong>
          <p className="small" style={{ margin: "4px 0" }}>{supports.length ? supports.join(" · ") : "No supports selected yet."}</p>
          {profile.note.trim() ? <p className="tiny muted" style={{ margin: 0 }}>{profile.note}</p> : null}
          <p className="tiny muted" style={{ marginTop: 6, marginBottom: 0 }}>Device profile only · Made By Anyel Gonzalez</p>
        </div>
      </div>
    </div>
  );
}
