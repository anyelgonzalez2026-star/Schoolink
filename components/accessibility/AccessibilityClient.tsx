"use client";

import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/icons";
import { Progress } from "@/components/ui";
import {
  isRtl,
  type AccessibilityProfile,
} from "@/lib/accessibility";

const DEVICE_KEY = "schoolink.accessibility.v1";

type DevicePrefs = {
  textSize?: number;
  lineSpacing?: number;
  wideFont?: boolean;
  contrast?: boolean;
  reducedMotion?: boolean;
  readingRuler?: boolean;
  focusMode?: boolean;
  speechRate?: number;
  speechVoice?: string;
};

export function AccessibilityRuntime({ profile }: { profile: AccessibilityProfile }) {
  useEffect(() => {
    document.documentElement.lang = profile.locale;
    document.documentElement.dir = isRtl(profile.locale) ? "rtl" : "ltr";
  }, [profile.locale]);
  return null;
}

export function ApplyProfileButton({ profile }: { profile: AccessibilityProfile }) {
  const [status, setStatus] = useState("");
  function apply() {
    let current: DevicePrefs = {};
    try {
      const raw = window.localStorage.getItem(DEVICE_KEY);
      if (raw) current = JSON.parse(raw) as DevicePrefs;
    } catch {
      current = {};
    }
    try {
      window.localStorage.setItem(DEVICE_KEY, JSON.stringify({
        ...current,
        textSize: profile.textSize,
        lineSpacing: profile.lineSpacing,
        wideFont: profile.wideFont,
        contrast: profile.contrast,
        reducedMotion: profile.reducedMotion,
        readingRuler: profile.readingRuler,
        focusMode: profile.focusMode,
      }));
      document.documentElement.lang = profile.locale;
      document.documentElement.dir = isRtl(profile.locale) ? "rtl" : "ltr";
      setStatus("Applied to this device. Reloading…");
      window.setTimeout(() => window.location.reload(), 450);
    } catch {
      setStatus("This browser blocked device storage. The account profile is still saved.");
    }
  }
  return (
    <div className="row wrap">
      <button className="btn btn-primary btn-sm" type="button" onClick={apply}>
        <Icon name="download" /> Apply account profile to this device
      </button>
      <span className="tiny muted" role="status" aria-live="polite">{status}</span>
    </div>
  );
}

export function FocusTimer({ focusMinutes, breakMinutes }: { focusMinutes: number; breakMinutes: number }) {
  const focusSeconds = Math.max(1, focusMinutes) * 60;
  const breakSeconds = Math.max(1, breakMinutes) * 60;
  const [phase, setPhase] = useState<"focus" | "break">("focus");
  const [secondsLeft, setSecondsLeft] = useState(focusSeconds);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((current) => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (secondsLeft > 0) return;
    const next = phase === "focus" ? "break" : "focus";
    setPhase(next);
    setSecondsLeft(next === "focus" ? focusSeconds : breakSeconds);
  }, [secondsLeft, phase, focusSeconds, breakSeconds]);

  useEffect(() => {
    setSecondsLeft(focusSeconds);
    setPhase("focus");
    setRunning(false);
  }, [focusSeconds]);

  const total = phase === "focus" ? focusSeconds : breakSeconds;
  const percent = total ? ((total - secondsLeft) / total) * 100 : 0;
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = secondsLeft % 60;

  return (
    <div>
      <div className="row-between wrap">
        <div>
          <strong className="small">{phase === "focus" ? "Focus block" : "Break"}</strong>
          <div className="tiny muted">{focusMinutes} minutes focus · {breakMinutes} minute break</div>
        </div>
        <span className="badge" aria-label={`${minutes} minutes ${seconds} seconds remaining`}>{String(minutes).padStart(2, "0")}:{String(seconds).padStart(2, "0")}</span>
      </div>
      <div className="mt-2"><Progress value={percent} tone={phase === "focus" ? "blue" : "green"} label={phase === "focus" ? "Focus progress" : "Break progress"} /></div>
      <div className="row wrap mt-2">
        <button className="btn btn-sm btn-primary" type="button" onClick={() => setRunning((value) => !value)}>
          <Icon name={running ? "clock" : "play"} /> {running ? "Pause" : "Start"}
        </button>
        <button className="btn btn-sm" type="button" onClick={() => { setRunning(false); setPhase("focus"); setSecondsLeft(focusSeconds); }}>
          Reset
        </button>
      </div>
      <p className="hint">The timer stays in this browser. It does not block other apps or change school records.</p>
    </div>
  );
}

type AuditResult = { label: string; state: "pass" | "fail" | "info"; detail: string };

function accessibleName(element: Element): string {
  return [
    element.getAttribute("aria-label"),
    element.getAttribute("aria-labelledby") ? document.getElementById(element.getAttribute("aria-labelledby") || "")?.textContent : "",
    element.textContent,
    element.getAttribute("title"),
  ].filter(Boolean).join(" ").trim();
}

export function LandmarkAudit() {
  const [results, setResults] = useState<AuditResult[] | null>(null);
  const [ranAt, setRanAt] = useState("");

  function scan() {
    const main = document.querySelector("main#main-content");
    const skip = document.querySelector('a.skip-link[href="#main-content"]') || document.querySelector('a[href="#main-content"]');
    const navs = Array.from(document.querySelectorAll("nav"));
    const unlabeledNavs = navs.filter((nav) => !nav.getAttribute("aria-label") && !nav.getAttribute("aria-labelledby"));
    const headings = Array.from(document.querySelectorAll("h1"));
    const images = Array.from(document.querySelectorAll("img")).filter((img) => !img.hasAttribute("alt"));
    const controls = Array.from(document.querySelectorAll<HTMLElement>("input, select, textarea")).filter((element) => {
      const input = element as HTMLInputElement;
      return input.type !== "hidden" && !input.disabled;
    });
    const unlabeledControls = controls.filter((element) => {
      if (element.getAttribute("aria-label") || element.getAttribute("aria-labelledby") || element.closest("label")) return false;
      const id = element.id;
      return !(id && document.querySelector(`label[for="${CSS.escape(id)}"]`));
    });
    const namelessButtons = Array.from(document.querySelectorAll("button")).filter((button) => !accessibleName(button));
    const namelessLinks = Array.from(document.querySelectorAll("a")).filter((link) => !accessibleName(link) && !link.querySelector("img[alt]:not([alt=''])"));

    const next: AuditResult[] = [
      { label: "Skip link", state: skip ? "pass" : "fail", detail: skip ? "A skip link targets the main content." : "No skip link to #main-content was found on this page." },
      { label: "Main landmark", state: main ? "pass" : "fail", detail: main ? "A main landmark is present." : "No main#main-content landmark was found." },
      { label: "Navigation labels", state: navs.length && !unlabeledNavs.length ? "pass" : "fail", detail: navs.length ? `${navs.length} navigation region(s); ${unlabeledNavs.length} without a label.` : "No navigation region was found." },
      { label: "Page heading", state: headings.length === 1 ? "pass" : "fail", detail: `${headings.length} h1 heading(s) on the page.` },
      { label: "Image alternatives", state: images.length === 0 ? "pass" : "fail", detail: images.length ? `${images.length} image(s) have no alt attribute.` : "No images without alt text." },
      { label: "Form labels", state: unlabeledControls.length === 0 ? "pass" : "fail", detail: unlabeledControls.length ? `${unlabeledControls.length} visible control(s) need a label.` : `${controls.length} visible control(s) have an accessible label.` },
      { label: "Button names", state: namelessButtons.length === 0 ? "pass" : "fail", detail: namelessButtons.length ? `${namelessButtons.length} button(s) have no accessible name.` : "Every button has a name." },
      { label: "Link names", state: namelessLinks.length === 0 ? "pass" : "fail", detail: namelessLinks.length ? `${namelessLinks.length} link(s) have no accessible name.` : "Every link has a name." },
      { label: "Document language", state: document.documentElement.lang ? "pass" : "fail", detail: document.documentElement.lang ? `Document language is “${document.documentElement.lang}”.` : "The html element has no lang attribute." },
      { label: "Screen-reader announcements", state: "info", detail: "Automated checks cannot confirm announcement order or reading quality. Test with your screen reader." },
    ];
    setResults(next);
    setRanAt(new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }));
  }

  const passed = useMemo(() => results?.filter((result) => result.state === "pass").length || 0, [results]);
  const failed = useMemo(() => results?.filter((result) => result.state === "fail").length || 0, [results]);

  return (
    <div>
      <div className="row-between wrap">
        <div>
          <strong className="small">Page landmark and label audit</strong>
          <div className="tiny muted">Runs in this browser against the current page. It is not a substitute for a screen-reader test.</div>
        </div>
        <button className="btn btn-sm" type="button" onClick={scan}><Icon name="search" /> Run audit</button>
      </div>
      {results ? (
        <div className="mt-2">
          <div className="row wrap mb-2"><span className="badge badge-green">{passed} pass</span><span className={`badge ${failed ? "badge-red" : "badge-green"}`}>{failed} fail</span><span className="tiny muted">Checked at {ranAt}</span></div>
          <div className="stack-sm" role="status" aria-live="polite">
            {results.map((result) => (
              <div key={result.label} className="row-between" style={{ gap: 12, alignItems: "flex-start", borderBottom: "1px solid var(--line)", paddingBottom: 7 }}>
                <div>
                  <div className="small strong">{result.label}</div>
                  <div className="tiny muted">{result.detail}</div>
                </div>
                <span className={`badge ${result.state === "pass" ? "badge-green" : result.state === "fail" ? "badge-red" : "badge-amber"}`}>{result.state === "pass" ? "Pass" : result.state === "fail" ? "Review" : "Manual"}</span>
              </div>
            ))}
          </div>
        </div>
      ) : <p className="hint">Choose Run audit after the page loads. The check looks for landmarks, headings, image alternatives, form labels, link names and the document language.</p>}
    </div>
  );
}
