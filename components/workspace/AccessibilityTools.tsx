"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";

const STORAGE_KEY = "schoolink.accessibility.v1";
const SAMPLE = "Schoolink brings classes, learning, family messages, and school operations into one place. Every person sees only what their role and school membership allow.";

type AccessibilityPrefs = {
  textSize: number;
  lineSpacing: number;
  wideFont: boolean;
  contrast: boolean;
  reducedMotion: boolean;
  readingRuler: boolean;
  focusMode: boolean;
  speechRate: number;
  speechVoice: string;
};

const DEFAULTS: AccessibilityPrefs = {
  textSize: 100,
  lineSpacing: 1.65,
  wideFont: false,
  contrast: false,
  reducedMotion: false,
  readingRuler: false,
  focusMode: false,
  speechRate: 0.95,
  speechVoice: "",
};

type SpeechState = "idle" | "speaking" | "paused";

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

type RecognitionConstructor = new () => RecognitionLike;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readPrefs(): Partial<AccessibilityPrefs> | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccessibilityPrefs>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function normalizePrefs(raw: Partial<AccessibilityPrefs> | null, fallbackSize: number): AccessibilityPrefs {
  return {
    textSize: clamp(Number(raw?.textSize) || fallbackSize, 90, 160),
    lineSpacing: clamp(Number(raw?.lineSpacing) || DEFAULTS.lineSpacing, 1.3, 2.3),
    wideFont: raw?.wideFont === true,
    contrast: raw?.contrast === true,
    reducedMotion: raw?.reducedMotion === true,
    readingRuler: raw?.readingRuler === true,
    focusMode: raw?.focusMode === true,
    speechRate: clamp(Number(raw?.speechRate) || DEFAULTS.speechRate, 0.5, 1.8),
    speechVoice: typeof raw?.speechVoice === "string" ? raw.speechVoice : "",
  };
}

export function AccessibilityTools() {
  const [prefs, setPrefs] = useState<AccessibilityPrefs>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [recognitionAvailable, setRecognitionAvailable] = useState(false);
  const [speechState, setSpeechState] = useState<SpeechState>("idle");
  const [speechError, setSpeechError] = useState("");
  const [dictation, setDictation] = useState("");
  const [listening, setListening] = useState(false);
  const [sttError, setSttError] = useState("");
  const [dictationStatus, setDictationStatus] = useState("");
  const [rulerAvailable, setRulerAvailable] = useState(true);
  const accountScale = useRef(100);
  const ruler = useRef<HTMLDivElement | null>(null);
  const recognition = useRef<RecognitionLike | null>(null);
  const dictationBase = useRef("");

  const recognitionConstructor = typeof window !== "undefined"
    ? ((window as unknown as { SpeechRecognition?: RecognitionConstructor }).SpeechRecognition
      || (window as unknown as { webkitSpeechRecognition?: RecognitionConstructor }).webkitSpeechRecognition)
    : undefined;

  useEffect(() => {
    setSpeechSupported(Boolean(window.speechSynthesis) && typeof SpeechSynthesisUtterance !== "undefined");
    setRecognitionAvailable(Boolean(recognitionConstructor));
  }, [recognitionConstructor]);

  useEffect(() => {
    const host = document.querySelector(".shell")?.parentElement;
    const current = host instanceof HTMLElement
      ? parseFloat(getComputedStyle(host).getPropertyValue("--text-scale")) || 1
      : 1;
    accountScale.current = Math.round(current * 100);
    setPrefs(normalizePrefs(readPrefs(), 100));
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
      setStorageBlocked(false);
    } catch {
      setStorageBlocked(true);
    }
    const body = document.body;
    body.classList.toggle("a11y-wide-font", prefs.wideFont);
    body.classList.toggle("a11y-contrast", prefs.contrast);
    body.classList.toggle("a11y-reduce-motion", prefs.reducedMotion);
    body.classList.toggle("a11y-lines", true);
    body.classList.toggle("a11y-focus-mode", prefs.focusMode);
    body.style.setProperty("--a11y-line-height", String(prefs.lineSpacing));
    body.style.setProperty("--a11y-text-scale", String(prefs.textSize / 100));
  }, [prefs, loaded]);

  useEffect(() => {
    if (!speechSupported) return;
    const load = () => {
      const next = window.speechSynthesis.getVoices();
      setVoices(next);
      setPrefs((current) => current.speechVoice || !next[0] ? current : { ...current, speechVoice: next[0].name });
    };
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", load);
      window.speechSynthesis.cancel();
    };
  }, [speechSupported]);

  useEffect(() => {
    if (!prefs.readingRuler) return;
    const finePointer = window.matchMedia("(pointer: fine)").matches;
    setRulerAvailable(finePointer);
    if (!finePointer) return;
    const move = (event: PointerEvent) => {
      if (ruler.current) ruler.current.style.top = `${Math.max(0, event.clientY - 22)}px`;
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, [prefs.readingRuler]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && event.key === "1") {
        event.preventDefault();
        const main = document.getElementById("main-content");
        if (main) {
          main.setAttribute("tabindex", "-1");
          main.focus();
        }
      } else if (event.altKey && event.key === "2") {
        event.preventDefault();
        document.getElementById("a11y-controls")?.focus();
      } else if (event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        window.speechSynthesis?.cancel();
        setSpeechState("idle");
      } else if (event.key === "Escape") {
        window.speechSynthesis?.cancel();
        setSpeechState("idle");
        recognition.current?.stop();
        setListening(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      recognition.current?.stop();
    };
  }, []);

  function update<K extends keyof AccessibilityPrefs>(key: K, value: AccessibilityPrefs[K]) {
    setPrefs((current) => ({ ...current, [key]: value }));
  }

  function reset() {
    window.speechSynthesis?.cancel();
    setSpeechState("idle");
    setSpeechError("");
    recognition.current?.stop();
    setListening(false);
    setDictation("");
    setPrefs(DEFAULTS);
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore blocked storage.
    }
  }

  function speakText(text: string) {
    if (!speechSupported || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
      setSpeechError("This browser does not support text-to-speech. Use your device's screen reader instead.");
      return;
    }
    const clean = text.trim();
    if (!clean) {
      setSpeechError("There is no text to read. Select text on the page or use the sample.");
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = "en-US";
    utterance.rate = prefs.speechRate;
    const voice = voices.find((entry) => entry.name === prefs.speechVoice);
    if (voice) utterance.voice = voice;
    utterance.onend = () => setSpeechState("idle");
    utterance.onerror = () => setSpeechState("idle");
    setSpeechError("");
    setSpeechState("speaking");
    window.speechSynthesis.speak(utterance);
  }

  function togglePause() {
    if (!speechSupported) return;
    if (speechState === "speaking") {
      window.speechSynthesis.pause();
      setSpeechState("paused");
    } else if (speechState === "paused") {
      window.speechSynthesis.resume();
      setSpeechState("speaking");
    }
  }

  function stopSpeech() {
    window.speechSynthesis?.cancel();
    setSpeechState("idle");
  }

  function readSelection() {
    const selection = window.getSelection()?.toString().trim() || "";
    if (!selection) {
      setSpeechError("Select some text on the page first, then choose “Read selected text”.");
      return;
    }
    speakText(selection);
  }

  function readPageHeadings() {
    const main = document.getElementById("main-content");
    const headings = main
      ? Array.from(main.querySelectorAll("h1, h2, h3"))
        .map((heading) => heading.textContent?.trim() || "")
        .filter(Boolean)
        .slice(0, 12)
      : [];
    if (headings.length < 2) {
      setSpeechError("This page has too few headings to summarize. Use “Read this sample” or select text.");
      return;
    }
    speakText(`Page summary for ${document.title}. Sections: ${headings.join(". ")}.`);
  }

  function startDictation() {
    setSttError("");
    setDictationStatus("");
    if (!recognitionConstructor) {
      setSttError("This browser does not support speech input. You can type in the practice box instead.");
      return;
    }
    if (listening) {
      recognition.current?.stop();
      setListening(false);
      return;
    }
    const recognizer = new recognitionConstructor();
    recognizer.lang = "en-US";
    recognizer.continuous = true;
    recognizer.interimResults = true;
    dictationBase.current = dictation.trim();
    recognizer.onresult = (event) => {
      let chunk = "";
      for (let index = 0; index < event.results.length; index += 1) {
        const alternative = event.results[index][0];
        if (alternative) chunk += `${alternative.transcript} `;
      }
      const spoken = chunk.trim();
      const prefix = dictationBase.current;
      setDictation(spoken ? `${prefix}${prefix ? " " : ""}${spoken}` : prefix);
    };
    recognizer.onerror = (event) => {
      setListening(false);
      setSttError(event.error === "not-allowed"
        ? "Microphone permission was denied. Allow the microphone in your browser or type instead."
        : "Speech input stopped. Check your microphone and try again.");
    };
    recognizer.onend = () => setListening(false);
    recognition.current = recognizer;
    try {
      recognizer.start();
      setListening(true);
    } catch {
      setSttError("Speech input could not start. Check microphone permission and try again.");
      setListening(false);
    }
  }

  async function copyDictation() {
    if (!dictation.trim()) {
      setDictationStatus("Nothing to copy yet.");
      return;
    }
    if (!navigator.clipboard) {
      setDictationStatus("Copy is not available in this browser. Select the text and copy it manually.");
      return;
    }
    try {
      await navigator.clipboard.writeText(dictation);
      setDictationStatus("Dictation copied.");
    } catch {
      setDictationStatus("Copy failed. Select the text and copy it manually.");
    }
  }

  const previewStyle = {
    fontSize: `${Math.max(14, Math.round(15 * (accountScale.current / 100) * (prefs.textSize / 100)))}px`,
    lineHeight: prefs.lineSpacing,
    fontFamily: prefs.wideFont ? "\"Trebuchet MS\", Verdana, Tahoma, sans-serif" : undefined,
    letterSpacing: prefs.wideFont ? "0.025em" : undefined,
    wordSpacing: prefs.wideFont ? "0.08em" : undefined,
    background: prefs.contrast ? "#000" : "var(--surface-2)",
    color: prefs.contrast ? "#fff" : "var(--text)",
  };

  return (
    <>
      <section id="a11y-controls" tabIndex={-1} aria-labelledby="a11y-controls-title" className="stack">
        <div className="row-between wrap">
          <div>
            <h2 id="a11y-controls-title" style={{ fontSize: 18 }}>Reading and speech controls</h2>
            <p className="small muted" style={{ margin: "3px 0 0" }}>Saved on this device. They also load in Special Learning practice.</p>
          </div>
          <div className="row wrap">
            <a className="btn btn-sm" href="/special-learning"><Icon name="accessibility" /> Learning supports</a>
            <button className="btn btn-sm" type="button" onClick={reset}><Icon name="refresh" /> Reset</button>
          </div>
        </div>

        {storageBlocked ? <div className="alert alert-warn" role="status">This browser blocked device storage. The controls work for this visit, but they will not be saved.</div> : null}

        <div className="grid grid-wide">
          <div className="stack">
            <div className="card">
              <div className="card-head"><h2>Reading display</h2><span className="badge">{prefs.textSize}%</span></div>
              <div className="card-body stack-sm">
                <div>
                  <label htmlFor="a11y-text-size">Text size: {prefs.textSize}% of your account size</label>
                  <input
                    id="a11y-text-size"
                    type="range"
                    min={90}
                    max={160}
                    step={5}
                    value={prefs.textSize}
                    onChange={(event) => update("textSize", Number(event.target.value))}
                    style={{ width: "100%" }}
                    aria-describedby="a11y-size-help"
                  />
                  <p id="a11y-size-help" className="hint">This scales your reading size on this device. It does not change the account default in Settings. Reset returns to 100%.</p>
                </div>
                <div>
                  <label htmlFor="a11y-line-height">Line spacing: {prefs.lineSpacing.toFixed(1)}</label>
                  <input
                    id="a11y-line-height"
                    type="range"
                    min={1.3}
                    max={2.3}
                    step={0.1}
                    value={prefs.lineSpacing}
                    onChange={(event) => update("lineSpacing", Number(event.target.value))}
                    style={{ width: "100%" }}
                  />
                </div>
                <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend className="small strong" style={{ marginBottom: 6 }}>Display options</legend>
                  <div className="stack-sm">
                    <label className="check"><input type="checkbox" checked={prefs.wideFont} onChange={(event) => update("wideFont", event.target.checked)} /> Wide, simple font and letter spacing</label>
                    <label className="check"><input type="checkbox" checked={prefs.contrast} onChange={(event) => update("contrast", event.target.checked)} /> High contrast colours</label>
                    <label className="check"><input type="checkbox" checked={prefs.reducedMotion} onChange={(event) => update("reducedMotion", event.target.checked)} /> Reduce animation and motion</label>
                    <label className="check"><input type="checkbox" checked={prefs.focusMode} onChange={(event) => update("focusMode", event.target.checked)} /> Focus mode: dim navigation and decoration</label>
                    <label className="check"><input type="checkbox" checked={prefs.readingRuler} onChange={(event) => update("readingRuler", event.target.checked)} /> Reading ruler follows the pointer</label>
                  </div>
                </fieldset>
                {prefs.readingRuler && !rulerAvailable ? <div className="alert alert-info" role="status">The reading ruler needs a mouse or trackpad. Touch devices can use the wide reading font and line spacing instead.</div> : null}
                <p className="hint" style={{ margin: 0 }}>These are reading preferences, not a diagnosis. Use what helps you and change it at any time.</p>
              </div>
            </div>

            <div className="card">
              <div className="card-head"><h2>Text to speech</h2><span className="badge">{speechSupported ? "Device voices" : "Not supported"}</span></div>
              <div className="card-body stack-sm">
                <div className="row wrap">
                  <button className="btn btn-sm btn-primary" type="button" onClick={() => speakText(SAMPLE)}><Icon name="volume" /> Read this sample</button>
                  <button className="btn btn-sm" type="button" onClick={readSelection}><Icon name="docs" /> Read selected text</button>
                  <button className="btn btn-sm" type="button" onClick={readPageHeadings}><Icon name="list" /> Read page headings</button>
                </div>
                <div className="row wrap">
                  <button className="btn btn-sm" type="button" onClick={togglePause} disabled={speechState === "idle"}>{speechState === "paused" ? "Resume" : "Pause"}</button>
                  <button className="btn btn-sm" type="button" onClick={stopSpeech} disabled={speechState === "idle"}>Stop</button>
                  <span className="tiny muted" role="status" aria-live="polite">
                    {speechState === "speaking" ? "Reading aloud." : speechState === "paused" ? "Reading paused." : "Speech ready."}
                  </span>
                </div>
                <div className="form-grid">
                  <div>
                    <label htmlFor="a11y-speech-rate">Speed: {prefs.speechRate.toFixed(2)}×</label>
                    <input id="a11y-speech-rate" type="range" min={0.5} max={1.8} step={0.05} value={prefs.speechRate} onChange={(event) => update("speechRate", Number(event.target.value))} />
                  </div>
                  <div>
                    <label htmlFor="a11y-speech-voice">Voice</label>
                    <select id="a11y-speech-voice" value={prefs.speechVoice} onChange={(event) => update("speechVoice", event.target.value)}>
                      {!voices.length ? <option value="">Device default</option> : null}
                      {voices.map((voice) => <option key={voice.name} value={voice.name}>{voice.name} ({voice.lang})</option>)}
                    </select>
                  </div>
                </div>
                {!speechSupported ? <div className="alert alert-warn" role="status">This browser has no text-to-speech engine. Use your device screen reader or another browser.</div> : null}
                {speechError ? <div className="alert alert-warn" role="alert">{speechError}</div> : null}
                <p className="hint" style={{ margin: 0 }}>Voices come from your device. Schoolink does not send the text to a speech service.</p>
              </div>
            </div>

            <div className="card">
                              <div className="card-head"><h2>Speech input practice</h2><span className="badge">{recognitionAvailable ? "Browser support" : "Not supported"}</span></div>
              <div className="card-body stack-sm">
                <label htmlFor="a11y-dictation">Dictation practice</label>
                <textarea
                  id="a11y-dictation"
                  rows={4}
                  value={dictation}
                  onChange={(event) => setDictation(event.target.value)}
                  placeholder="Start dictation or type here. Edit the words before you use them."
                />
                <div className="row wrap">
                  <button className={`btn ${listening ? "btn-danger" : "btn-primary"}`} type="button" onClick={startDictation} disabled={!recognitionAvailable}>
                    <Icon name="mic" /> {listening ? "Stop listening" : "Start dictation"}
                  </button>
                  <button className="btn btn-sm" type="button" onClick={copyDictation}>Copy text</button>
                  <button className="btn btn-sm" type="button" onClick={() => { setDictation(""); setDictationStatus("Cleared."); }}>Clear</button>
                  <span className="tiny muted" role="status" aria-live="polite">{listening ? "Listening…" : dictationStatus}</span>
                </div>
                {!recognitionAvailable ? <div className="alert alert-info" role="status">Speech input is not available in this browser. You can type in the box; nothing is blocked.</div> : null}
                {sttError ? <div className="alert alert-warn" role="alert">{sttError}</div> : null}
                <p className="hint" style={{ margin: 0 }}>Schoolink does not receive or store audio. Your browser or its speech provider may process the microphone input. Check before speaking private information.</p>
              </div>
            </div>
          </div>

          <div className="stack">
            <div className="card">
              <div className="card-head"><h2>Reading preview</h2><span className="badge">Live</span></div>
              <div className="card-body">
                <div style={{ ...previewStyle, border: "1px solid var(--line-strong)", borderRadius: 12, padding: 18 }}>
                  <p style={{ marginTop: 0 }}>{SAMPLE}</p>
                  <p style={{ marginBottom: 0 }}><strong>Keyboard check:</strong> press Tab to move through controls. Focus must stay visible. Select this sentence and choose “Read selected text” to hear it.</p>
                </div>
                <p className="hint" style={{ marginBottom: 0 }}>The preview and this page use the same saved settings. Normal colours return when you reset.</p>
              </div>
            </div>

            <div className="card">
              <div className="card-head"><h2>Keyboard shortcuts</h2></div>
              <div className="card-body table-wrap">
                <table className="data">
                  <caption className="sr-only">Keyboard shortcuts on the accessibility page</caption>
                  <thead><tr><th scope="col">Action</th><th scope="col">Keys</th></tr></thead>
                  <tbody>
                    <tr><td>Move through controls</td><td><span className="kbd">Tab</span> / <span className="kbd">Shift</span> + <span className="kbd">Tab</span></td></tr>
                    <tr><td>Activate a control</td><td><span className="kbd">Enter</span> or <span className="kbd">Space</span></td></tr>
                    <tr><td>Focus main content</td><td><span className="kbd">Alt</span> + <span className="kbd">1</span></td></tr>
                    <tr><td>Focus these controls</td><td><span className="kbd">Alt</span> + <span className="kbd">2</span></td></tr>
                    <tr><td>Stop speech or dictation</td><td><span className="kbd">Esc</span> or <span className="kbd">Alt</span> + <span className="kbd">S</span></td></tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="card">
              <div className="card-head"><h2>Support and limits</h2></div>
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Visible keyboard focus</span><span className="badge badge-green">Built in</span></div>
                <div className="row-between"><span>Screen-reader landmarks</span><span className="badge badge-green">Built in</span></div>
                <div className="row-between"><span>Text-to-speech</span><span className={`badge ${speechSupported ? "badge-green" : "badge-amber"}`}>{speechSupported ? "Device voices" : "Unavailable"}</span></div>
                <div className="row-between"><span>Speech to text</span><span className={`badge ${recognitionAvailable ? "badge-green" : "badge-amber"}`}>{recognitionAvailable ? "Browser support" : "Unavailable"}</span></div>
                <div className="row-between"><span>Meeting captions</span><span className="badge badge-amber">External provider needed</span></div>
                <p style={{ margin: "4px 0 0" }}>This build has no caption or transcript provider. It does not claim to generate captions. Device voices and speech recognition vary by browser and operating system.</p>
                <p style={{ marginBottom: 0 }}>Preferences stay in this browser. They are not a school accommodation record and are not shared with staff.</p>
              </div>
            </div>
          </div>
        </div>
      </section>
      {prefs.readingRuler && rulerAvailable ? <div ref={ruler} className="a11y-ruler" aria-hidden="true" /> : null}
    </>
  );
}
