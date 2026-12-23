"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { SLIDE_THEMES, type SlideInput } from "./types";
import { saveDeckAction } from "@/app/actions/productivity";

type SlideState = SlideInput & { id?: string };

export function DeckEditor({ deckId, initialTitle, initialTheme, initialSlides, canEdit }: {
  deckId: string; initialTitle: string; initialTheme: string; initialSlides: SlideState[]; canEdit: boolean;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [theme, setTheme] = useState(initialTheme);
  const [slides, setSlides] = useState<SlideState[]>(initialSlides.length ? initialSlides : [{ title: "Untitled slide", body: "", notes: "", layout: "title" }]);
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [present, setPresent] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const t = SLIDE_THEMES[theme] || SLIDE_THEMES.ocean;
  const slide = slides[active] || slides[0];
  const wordCount = useMemo(() => slides.reduce((n, s) => n + (`${s.title} ${s.body} ${s.notes}`).trim().split(/\s+/).filter(Boolean).length, 0), [slides]);

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (!present) return;
      if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); setActive((a) => Math.min(slides.length - 1, a + 1)); }
      if (e.key === "ArrowLeft") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
      if (e.key === "Escape") setPresent(false);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [present, slides.length]);

  useEffect(() => {
    if (present && overlayRef.current && !document.fullscreenElement) {
      overlayRef.current.requestFullscreen?.().catch(() => {});
    }
    if (!present && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }, [present]);

  function patch(p: Partial<SlideState>) {
    if (!canEdit) return;
    setSlides((prev) => prev.map((s, i) => (i === active ? { ...s, ...p } : s)));
    setStatus("dirty");
  }

  function addSlide() {
    if (!canEdit) return;
    setSlides((prev) => [...prev, { title: "New slide", body: "", notes: "", layout: "title-body" }]);
    setActive(slides.length);
    setStatus("dirty");
  }

  function deleteSlide(i: number) {
    if (!canEdit || slides.length <= 1) return;
    setSlides((prev) => prev.filter((_, idx) => idx !== i));
    setActive(Math.max(0, i - 1));
    setStatus("dirty");
  }

  function move(i: number, dir: -1 | 1) {
    if (!canEdit) return;
    const to = i + dir;
    if (to < 0 || to >= slides.length) return;
    setSlides((prev) => {
      const next = [...prev];
      [next[i], next[to]] = [next[to], next[i]];
      return next;
    });
    setActive(to);
    setStatus("dirty");
  }

  async function save() {
    if (!canEdit) return;
    setStatus("saving");
    try {
      await saveDeckAction(deckId, title, theme, slides.map((s) => ({ id: s.id, title: s.title, body: s.body, notes: s.notes, layout: s.layout, bg: s.bg })));
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  }

  function printDeck() {
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!doctype html><html><head><title>${title.replace(/[<>&]/g, "")}</title><style>
      @page{size:landscape;margin:0} body{margin:0;font-family:system-ui,-apple-system,sans-serif}
      .slide{width:100vw;height:100vh;display:flex;flex-direction:column;justify-content:center;padding:8vw;box-sizing:border-box;page-break-after:always;background:${t.bg};color:${t.fg}}
      h2{font-size:5vw;margin:0 0 2vw} p{font-size:2.3vw;white-space:pre-line;margin:0;line-height:1.5}
      .title{align-items:center;text-align:center}
    </style></head><body>${slides.map((s) => `<div class="slide ${s.layout}"><h2>${escapeHtml(s.title)}</h2><p>${escapeHtml(s.layout === "bullets" ? s.body.split("\n").filter(Boolean).map((l) => `• ${l}`).join("\n") : s.body)}</p></div>`).join("")}</body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  }

  return (
    <div>
      <div className="row-between wrap mb-2" style={{ gap: 10 }}>
        <input
          value={title}
          onChange={(e) => { setTitle(e.target.value); setStatus("dirty"); }}
          readOnly={!canEdit}
          aria-label="Presentation title"
          style={{ border: 0, background: "transparent", fontSize: 22, fontWeight: 680, letterSpacing: "-0.02em", maxWidth: 480, padding: 0 }}
        />
        <div className="row wrap">
          <span className={`badge ${status === "saved" ? "badge-green" : status === "error" ? "badge-red" : "badge-amber"}`}>
            {status === "saved" ? "Saved" : status === "saving" ? "Saving…" : status === "dirty" ? "Unsaved changes" : "Save failed"}
          </span>
          {canEdit ? <button className="btn btn-sm btn-primary" onClick={save} type="button"><Icon name="save" /> Save</button> : null}
          <button className="btn btn-sm" onClick={() => setPresent(true)} type="button"><Icon name="screen" /> Present</button>
          <button className="btn btn-sm" onClick={printDeck} type="button"><Icon name="download" /> Print / PDF</button>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "154px minmax(0,1fr) 280px", alignItems: "start", gap: 14 }}>
        <div className="stack-sm" style={{ maxHeight: "62vh", overflowY: "auto", paddingRight: 2 }}>
          {slides.map((s, i) => (
            <div key={i} onClick={() => setActive(i)} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setActive(i)} className={`slide-thumb ${i === active ? "active" : ""}`} style={{ background: t.bg, color: t.fg }} aria-label={`Slide ${i + 1}`}>
              <div style={{ fontSize: 7, opacity: 0.6, marginBottom: 2 }}>{i + 1}</div>
              <strong style={{ fontSize: 8, color: t.fg }}>{s.title || "Untitled"}</strong>
              <div style={{ fontSize: 6, opacity: 0.7, overflow: "hidden", maxHeight: 26 }}>{s.body}</div>
            </div>
          ))}
          {canEdit ? <button className="btn btn-sm" onClick={addSlide} type="button"><Icon name="plus" /> Add slide</button> : null}
        </div>

        <div>
          <div className="slide" style={{ background: t.bg, color: t.fg }} aria-live="polite">
            <div style={{ position: "absolute", top: 18, left: 26, width: 36, height: 4, background: t.accent, borderRadius: 4 }} />
            {slide.layout === "title" ? (
              <div style={{ textAlign: "center" }}>
                <h2>{slide.title || "Untitled slide"}</h2>
                <p>{slide.body}</p>
              </div>
            ) : (
              <>
                <h2>{slide.title || "Untitled slide"}</h2>
                <p>{slide.layout === "bullets" ? slide.body.split("\n").filter(Boolean).map((l) => `• ${l}`).join("\n") : slide.body}</p>
              </>
            )}
            <div style={{ position: "absolute", bottom: 14, right: 20, fontSize: 10, opacity: 0.55 }}>{active + 1} / {slides.length}</div>
          </div>
          {canEdit ? (
            <div className="stack-sm" style={{ marginTop: 10 }}>
              <div className="row">
                <button className="btn btn-sm" type="button" onClick={() => move(active, -1)} disabled={active === 0} aria-label="Move slide up"><Icon name="chevron-left" /> Move</button>
                <button className="btn btn-sm" type="button" onClick={() => move(active, 1)} disabled={active === slides.length - 1} aria-label="Move slide down">Move <Icon name="chevron-right" /></button>
                <span className="spacer" />
                <button className="btn btn-sm btn-danger" type="button" onClick={() => deleteSlide(active)} disabled={slides.length <= 1}><Icon name="trash" /> Delete slide</button>
              </div>
              <div>
                <label htmlFor="slide-title">Slide title</label>
                <input id="slide-title" value={slide.title} onChange={(e) => patch({ title: e.target.value })} />
              </div>
              <div>
                <label htmlFor="slide-body">Slide text</label>
                <textarea id="slide-body" rows={4} value={slide.body} onChange={(e) => patch({ body: e.target.value })} />
              </div>
              <div className="form-grid">
                <div>
                  <label htmlFor="slide-layout">Layout</label>
                  <select id="slide-layout" value={slide.layout} onChange={(e) => patch({ layout: e.target.value })}>
                    <option value="title">Title</option><option value="title-body">Title and body</option><option value="bullets">Bullets</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="slide-notes">Theme</label>
                  <select id="slide-notes" value={theme} onChange={(e) => { setTheme(e.target.value); setStatus("dirty"); }}>
                    {Object.keys(SLIDE_THEMES).map((k) => <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}</option>)}
                  </select>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <div className="stack">
          {canEdit ? (
            <div className="card card-pad">
              <div className="row-between"><strong className="small">Speaker notes</strong><span className="tiny muted">Private to editors</span></div>
              <textarea value={slide.notes} onChange={(e) => patch({ notes: e.target.value })} rows={7} style={{ marginTop: 8 }} placeholder="What you will say on this slide…" />
            </div>
          ) : (
            <div className="card card-pad"><strong className="small">Presenter notes</strong><p className="tiny muted" style={{ margin: "4px 0 0" }}>Speaker notes are private to the presentation owner and school administrators.</p></div>
          )}
          <div className="card card-pad">
            <strong className="small">Deck details</strong>
            <div className="stack-sm small muted" style={{ marginTop: 8 }}>
              <div className="row-between"><span>Slides</span><span>{slides.length}</span></div>
              <div className="row-between"><span>Words</span><span>{wordCount}</span></div>
              <div className="row-between"><span>Theme</span><span style={{ textTransform: "capitalize" }}>{theme}</span></div>
            </div>
          </div>
          <div className="card card-pad tiny muted">
            Keyboard: Arrow keys move slides in presenter mode. Escape exits. Changes are saved only when you press Save.
          </div>
        </div>
      </div>

      {present ? (
        <div ref={overlayRef} style={{ position: "fixed", inset: 0, zIndex: 120, background: "#000", display: "flex", flexDirection: "column" }}>
          <div className="row" style={{ padding: "8px 14px", color: "#cbd5e1", fontSize: 11 }}>
            <span>{active + 1} / {slides.length}</span>
            <span className="spacer" />
            <button className="btn btn-sm" onClick={() => setPresent(false)} type="button"><Icon name="close" /> Exit</button>
          </div>
          <div style={{ flex: 1, display: "grid", placeItems: "center", padding: 24 }}>
            <div className="slide" style={{ width: "min(94vw, 1500px)", background: t.bg, color: t.fg, padding: "5vw" }}>
              <h2>{(slides[active] || slides[0]).title}</h2>
              <p>{(slides[active] || slides[0]).layout === "bullets" ? (slides[active] || slides[0]).body.split("\n").filter(Boolean).map((l) => `• ${l}`).join("\n") : (slides[active] || slides[0]).body}</p>
            </div>
          </div>
          <div className="row" style={{ justifyContent: "center", gap: 10, padding: 16 }}>
            <button className="btn" onClick={() => setActive((a) => Math.max(0, a - 1))} type="button" disabled={active === 0}><Icon name="chevron-left" /> Back</button>
            <button className="btn btn-primary" onClick={() => setActive((a) => Math.min(slides.length - 1, a + 1))} type="button" disabled={active === slides.length - 1}>Next <Icon name="chevron-right" /></button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}
