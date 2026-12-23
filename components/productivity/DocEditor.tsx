"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";

type Props = { id: string; initialTitle: string; initialContent: string; canEdit: boolean; updatedAt: string };
type QueuedDraft = { title: string; content: string; savedAt: number };

const queueKey = (id: string) => `schoolink:doc-draft:${id}`;

export function DocEditor({ id, initialTitle, initialContent, canEdit, updatedAt }: Props) {
  const editorRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ title: initialTitle, content: initialContent });
  const [title, setTitle] = useState(initialTitle);
  const [status, setStatus] = useState<"saved" | "dirty" | "saving" | "error" | "offline">("saved");
  const [savedAt, setSavedAt] = useState(updatedAt);
  const [queuedAt, setQueuedAt] = useState<number | null>(null);
  const [words, setWords] = useState(0);

  function readQueued(): QueuedDraft | null {
    if (typeof window === "undefined") return null;
    try {
      const raw = localStorage.getItem(queueKey(id));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as QueuedDraft;
      return typeof parsed?.content === "string" && typeof parsed?.title === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeQueued(nextTitle: string, content: string) {
    try {
      const savedAtValue = Date.now();
      localStorage.setItem(queueKey(id), JSON.stringify({ title: nextTitle, content, savedAt: savedAtValue }));
      setQueuedAt(savedAtValue);
    } catch {
      // Storage can be full or blocked. The editor still reports the failed save.
    }
  }

  function clearQueued() {
    try { localStorage.removeItem(queueKey(id)); } catch {}
    setQueuedAt(null);
  }

  async function flushQueued() {
    if (!canEdit) return;
    const queued = readQueued();
    if (!queued) { setQueuedAt(null); return; }
    if (!navigator.onLine) { setStatus("offline"); return; }
    setStatus("saving");
    try {
      const res = await fetch(`/api/docs/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: queued.title, content: queued.content }),
      });
      if (!res.ok) throw new Error("save failed");
      const data = await res.json();
      const current = readQueued();
      if (!current || current.savedAt === queued.savedAt) clearQueued();
      setSavedAt(data.updated_at);
      setStatus("saved");
      if (editorRef.current && editorRef.current.innerHTML !== queued.content) {
        latest.current = { title: queued.title, content: editorRef.current.innerHTML };
        setStatus("dirty");
        timer.current = setTimeout(saveNow, 800);
      }
    } catch (error) {
      if (!navigator.onLine || error instanceof TypeError) setStatus("offline");
      else setStatus("error");
    }
  }

  useEffect(() => {
    document.execCommand("defaultParagraphSeparator", false, "p");
    const queued = readQueued();
    if (queued) {
      setTitle(queued.title);
      setQueuedAt(queued.savedAt);
      setStatus("offline");
      latest.current = { title: queued.title, content: queued.content };
      if (editorRef.current) {
        editorRef.current.innerHTML = queued.content;
        const text = (queued.content || "").replace(/<[^>]*>/g, " ").trim();
        setWords(text ? text.split(/\s+/).filter(Boolean).length : 0);
      }
      if (navigator.onLine) void flushQueued();
    }
  }, []);

  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const text = (el.innerText || "").trim();
    setWords(text ? text.split(/\s+/).length : 0);
  }, []);

  useEffect(() => {
    const onOnline = () => { void flushQueued(); };
    const onOffline = () => setStatus((current) => (current === "saved" ? current : "offline"));
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [canEdit, id]);

  useEffect(() => {
    function warn(e: BeforeUnloadEvent) {
      if (status === "dirty" || status === "saving" || status === "offline") {
        e.preventDefault();
        e.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [status]);

  async function saveNow() {
    if (!canEdit) return;
    const content = editorRef.current?.innerHTML ?? latest.current.content;
    const nextTitle = latest.current.title;
    latest.current = { title: nextTitle, content };
    if (timer.current) clearTimeout(timer.current);
    if (!navigator.onLine) {
      writeQueued(nextTitle, content);
      setStatus("offline");
      return;
    }
    setStatus("saving");
    try {
      const res = await fetch(`/api/docs/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: nextTitle, content }),
      });
      if (!res.ok) throw new Error("save failed");
      const data = await res.json();
      clearQueued();
      setSavedAt(data.updated_at);
      setStatus("saved");
    } catch (error) {
      if (!navigator.onLine || error instanceof TypeError) {
        writeQueued(nextTitle, content);
        setStatus("offline");
      } else {
        setStatus("error");
      }
    }
  }

  function schedule(content?: string, nextTitle = latest.current.title) {
    if (!canEdit) return;
    latest.current = { title: nextTitle, content: content ?? editorRef.current?.innerHTML ?? latest.current.content };
    if (timer.current) clearTimeout(timer.current);
    if (!navigator.onLine) {
      writeQueued(latest.current.title, latest.current.content);
      setStatus("offline");
      return;
    }
    setStatus("dirty");
    timer.current = setTimeout(saveNow, 1000);
  }

  function command(name: string, value?: string) {
    editorRef.current?.focus();
    document.execCommand(name, false, value);
    schedule();
  }

  function onEditorInput() {
    const el = editorRef.current;
    if (el) {
      const text = (el.innerText || "").trim();
      setWords(text ? text.split(/\s+/).length : 0);
    }
    schedule();
  }

  function insertLink() {
    const href = window.prompt("Link address (https://…)");
    if (href && /^https?:\/\//i.test(href)) command("createLink", href);
  }

  function insertTable() {
    command("insertHTML", "<table style='border-collapse:collapse;width:100%'><tbody><tr><td style='border:1px solid #cbd5e1;padding:8px'>Cell</td><td style='border:1px solid #cbd5e1;padding:8px'>Cell</td></tr><tr><td style='border:1px solid #cbd5e1;padding:8px'>Cell</td><td style='border:1px solid #cbd5e1;padding:8px'>Cell</td></tr></tbody></table><p></p>");
  }

  function download() {
    const safeTitle = title.replace(/[<>&]/g, "");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${safeTitle}</title><style>body{font-family:system-ui,sans-serif;max-width:760px;margin:40px auto;line-height:1.7;padding:0 20px}</style></head><body><h1>${safeTitle}</h1>${editorRef.current?.innerHTML || ""}<p style="color:#64748b;margin-top:40px">Made By Anyel Gonzalez · Schoolink</p></body></html>`;
    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "document"}.html`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div className="row-between wrap" style={{ marginBottom: 10 }}>
        <div className="row small muted">
          <span className={`badge ${status === "saved" ? "badge-green" : status === "error" ? "badge-red" : "badge-amber"}`}>
            {status === "saved" ? <><Icon name="check" size={12} /> Saved</> : status === "saving" ? "Saving…" : status === "dirty" ? "Unsaved changes" : status === "offline" ? <><Icon name="warning" size={12} /> Saved offline — will sync</> : "Save failed — retry"}
          </span>
          <span className="tiny muted">Last saved {new Date(savedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</span>
          <span className="tiny muted">{words} words</span>
        </div>
        <div className="row">
          {canEdit ? <button className="btn btn-sm" onClick={saveNow} type="button"><Icon name="save" /> Save</button> : null}
          <button className="btn btn-sm" onClick={download} type="button"><Icon name="download" /> Export HTML</button>
          <button className="btn btn-sm" onClick={() => window.print()} type="button"><Icon name="file" /> Print / PDF</button>
        </div>
      </div>
      {queuedAt ? (
        <div className="alert alert-warn" style={{ marginBottom: 10 }} role="status">
          <Icon name="warning" />
          <div style={{ flex: 1 }}>
            <strong>Offline draft saved on this device.</strong>
            <div className="tiny">Last change {new Date(queuedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" })}. It syncs when the connection returns.</div>
          </div>
          <button className="btn btn-sm" onClick={() => void flushQueued()} type="button">Sync now</button>
        </div>
      ) : null}
      <input
        value={title}
        onChange={(e) => { const next = e.target.value; setTitle(next); schedule(undefined, next); }}
        readOnly={!canEdit}
        aria-label="Document title"
        style={{ border: 0, background: "transparent", fontSize: 25, fontWeight: 680, letterSpacing: "-0.03em", padding: "4px 0 10px", boxShadow: "none", outline: "none" }}
      />
      {canEdit ? (
        <div className="toolbar" role="toolbar" aria-label="Formatting">
          <button className="toolbar-btn" type="button" onClick={() => command("bold")} title="Bold" aria-label="Bold"><strong>B</strong></button>
          <button className="toolbar-btn" type="button" onClick={() => command("italic")} title="Italic" aria-label="Italic"><em>I</em></button>
          <button className="toolbar-btn" type="button" onClick={() => command("underline")} title="Underline" aria-label="Underline"><u>U</u></button>
          <span className="toolbar-sep" />
          <button className="toolbar-btn" type="button" onClick={() => command("formatBlock", "h1")} title="Heading 1">H1</button>
          <button className="toolbar-btn" type="button" onClick={() => command("formatBlock", "h2")} title="Heading 2">H2</button>
          <button className="toolbar-btn" type="button" onClick={() => command("formatBlock", "h3")} title="Heading 3">H3</button>
          <button className="toolbar-btn" type="button" onClick={() => command("formatBlock", "p")} title="Paragraph">¶</button>
          <span className="toolbar-sep" />
          <button className="toolbar-btn" type="button" onClick={() => command("insertUnorderedList")} title="Bulleted list" aria-label="Bulleted list">•</button>
          <button className="toolbar-btn" type="button" onClick={() => command("insertOrderedList")} title="Numbered list" aria-label="Numbered list">1.</button>
          <button className="toolbar-btn" type="button" onClick={() => command("formatBlock", "blockquote")} title="Quote">❝</button>
          <span className="toolbar-sep" />
          <button className="toolbar-btn" type="button" onClick={insertLink} title="Insert link" aria-label="Insert link"><Icon name="link" size={14} /></button>
          <button className="toolbar-btn" type="button" onClick={insertTable} title="Insert table" aria-label="Insert table"><Icon name="grid" size={14} /></button>
          <button className="toolbar-btn" type="button" onClick={() => command("removeFormat")} title="Clear formatting">Tx</button>
          <span className="spacer" />
          <span className="tiny muted" style={{ paddingRight: 4 }}>Autosave on</span>
        </div>
      ) : null}
      <div
        ref={editorRef}
        className="doc-editor"
        contentEditable={canEdit}
        suppressContentEditableWarning
        onInput={onEditorInput}
        dangerouslySetInnerHTML={{ __html: initialContent || "<p>Start writing…</p>" }}
        aria-label="Document content"
        style={{ borderRadius: canEdit ? "0 0 var(--radius) var(--radius)" : "var(--radius)" }}
      />
      <div className="row-between tiny muted" style={{ marginTop: 8 }}>
        <span>Changes save automatically. Use “Save version” below to keep a named point in history.</span>
        <span>Made By Anyel Gonzalez</span>
      </div>
    </div>
  );
}
