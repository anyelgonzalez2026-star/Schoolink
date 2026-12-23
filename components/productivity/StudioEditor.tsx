"use client";

import { useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { saveStudioDesignAction } from "@/app/actions/productivity";
import type { StudioData, StudioElement } from "./types";

let seq = 1;
function newId() { return `e${Date.now().toString(36)}${seq++}`; }

export function StudioEditor({ id, initialTitle, initialData }: { id: string; initialTitle: string; initialData: StudioData }) {
  const [title, setTitle] = useState(initialTitle);
  const [data, setData] = useState<StudioData>(initialData);
  const [selectedId, setSelectedId] = useState<string | null>(initialData.elements[0]?.id ?? null);
  const [status, setStatus] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const stageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const selected = data.elements.find((e) => e.id === selectedId) || null;

  function update(patch: Partial<StudioData>) { setData((d) => ({ ...d, ...patch })); setStatus("dirty"); }
  function updateEl(elId: string, patch: Partial<StudioElement>) {
    setData((d) => ({ ...d, elements: d.elements.map((e) => (e.id === elId ? { ...e, ...patch } : e)) }));
    setStatus("dirty");
  }
  function add(type: "text" | "rect" | "circle") {
    const base: StudioElement = type === "text"
      ? { id: newId(), type, x: 110, y: 130, w: 520, h: 90, text: "Your text here", color: "#0f172a", fontSize: 44, fontWeight: 700 }
      : { id: newId(), type, x: 160, y: 150, w: 260, h: 180, color: "#ffffff", bg: type === "rect" ? "#2563eb" : "#0e7490", radius: 14 };
    setData((d) => ({ ...d, elements: [...d.elements, base] }));
    setSelectedId(base.id);
    setStatus("dirty");
  }
  function remove() {
    if (!selected) return;
    setData((d) => ({ ...d, elements: d.elements.filter((e) => e.id !== selected.id) }));
    setSelectedId(null);
    setStatus("dirty");
  }
  function duplicate() {
    if (!selected) return;
    const copy = { ...selected, id: newId(), x: selected.x + 24, y: selected.y + 24 };
    setData((d) => ({ ...d, elements: [...d.elements, copy] }));
    setSelectedId(copy.id);
    setStatus("dirty");
  }
  function layer(dir: -1 | 1) {
    if (!selected) return;
    setData((d) => {
      const arr = [...d.elements];
      const i = arr.findIndex((e) => e.id === selected.id);
      const j = i + dir;
      if (j < 0 || j >= arr.length) return d;
      [arr[i], arr[j]] = [arr[j], arr[i]];
      return { ...d, elements: arr };
    });
    setStatus("dirty");
  }
  function onPointerDown(e: React.PointerEvent, el: StudioElement) {
    e.stopPropagation();
    setSelectedId(el.id);
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    drag.current = { id: el.id, sx: e.clientX, sy: e.clientY, ox: el.x, oy: el.y };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  }
  function onPointerMove(e: React.PointerEvent) {
    if (!drag.current) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const dx = ((e.clientX - drag.current.sx) / rect.width) * data.width;
    const dy = ((e.clientY - drag.current.sy) / rect.height) * data.height;
    const el = data.elements.find((x) => x.id === drag.current?.id);
    if (!el) return;
    updateEl(el.id, {
      x: Math.max(0, Math.min(data.width - el.w, Math.round(drag.current.ox + dx))),
      y: Math.max(0, Math.min(data.height - el.h, Math.round(drag.current.oy + dy))),
    });
  }
  function onPointerUp() { drag.current = null; }

  async function save() {
    setStatus("saving");
    try { await saveStudioDesignAction(id, title, data); setStatus("saved"); } catch { setStatus("error"); }
  }

  function exportPng() {
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = data.width * scale;
    canvas.height = data.height * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(scale, scale);
    ctx.fillStyle = data.background;
    ctx.fillRect(0, 0, data.width, data.height);
    for (const el of data.elements) {
      if (el.type === "rect") {
        ctx.fillStyle = el.bg || el.color;
        ctx.beginPath();
        ctx.roundRect(el.x, el.y, el.w, el.h, el.radius || 0);
        ctx.fill();
      } else if (el.type === "circle") {
        ctx.fillStyle = el.bg || el.color;
        ctx.beginPath();
        ctx.ellipse(el.x + el.w / 2, el.y + el.h / 2, el.w / 2, el.h / 2, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = el.color;
        ctx.font = `${el.fontWeight || 400} ${el.fontSize || 32}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textBaseline = "top";
        const maxWidth = el.w;
        const lineHeight = (el.fontSize || 32) * 1.2;
        let line = "";
        let y = el.y;
        for (const paragraph of String(el.text || "").split("\n")) {
          const words = paragraph.split(/\s+/);
          for (const word of words) {
            const test = line ? `${line} ${word}` : word;
            if (ctx.measureText(test).width > maxWidth && line) {
              ctx.fillText(line, el.x, y);
              y += lineHeight;
              line = word;
            } else line = test;
          }
          ctx.fillText(line, el.x, y);
          y += lineHeight;
          line = "";
        }
      }
    }
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "schoolink-design"}.png`;
      a.click();
      URL.revokeObjectURL(url);
    }, "image/png");
  }

  const cqw = (n: number) => `${(n / data.width) * 100}cqw`;

  return (
    <div>
      <div className="row-between wrap mb-2" style={{ gap: 8 }}>
        <input value={title} onChange={(e) => { setTitle(e.target.value); setStatus("dirty"); }} aria-label="Design title" style={{ border: 0, background: "transparent", fontSize: 20, fontWeight: 680, maxWidth: 380, padding: 0 }} />
        <div className="row">
          <span className={`badge ${status === "saved" ? "badge-green" : status === "error" ? "badge-red" : "badge-amber"}`}>{status === "saved" ? "Saved" : status === "saving" ? "Saving…" : status === "error" ? "Save failed" : "Unsaved"}</span>
          <button className="btn btn-sm btn-primary" type="button" onClick={save}><Icon name="save" /> Save</button>
          <button className="btn btn-sm" type="button" onClick={exportPng}><Icon name="download" /> PNG</button>
          <button className="btn btn-sm" type="button" onClick={() => window.print()}><Icon name="file" /> Print</button>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "minmax(0,1fr) 240px", gap: 14, alignItems: "start" }}>
        <div>
          <div className="canvas-tools">
            <button className="btn btn-sm" type="button" onClick={() => add("text")}><Icon name="edit" /> Text</button>
            <button className="btn btn-sm" type="button" onClick={() => add("rect")}><Icon name="grid" /> Rectangle</button>
            <button className="btn btn-sm" type="button" onClick={() => add("circle")}><Icon name="target" /> Circle</button>
            <span className="spacer" />
            <label htmlFor="bg" style={{ margin: 0, alignSelf: "center" }}>Background</label>
            <input id="bg" type="color" value={data.background} onChange={(e) => update({ background: e.target.value })} style={{ width: 34, height: 28, padding: 2 }} />
          </div>
          <div
            ref={stageRef}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={onPointerUp}
            onPointerDown={() => setSelectedId(null)}
            style={{
              width: "100%", aspectRatio: `${data.width} / ${data.height}`, background: data.background,
              position: "relative", overflow: "hidden", border: "1px solid var(--line)", borderRadius: 12,
              boxShadow: "var(--shadow)", containerType: "inline-size", touchAction: "none", userSelect: "none",
            }}
          >
            {data.elements.map((el) => (
              <div
                key={el.id}
                onPointerDown={(e) => onPointerDown(e, el)}
                style={{
                  position: "absolute", left: `${(el.x / data.width) * 100}%`, top: `${(el.y / data.height) * 100}%`,
                  width: `${(el.w / data.width) * 100}%`, height: `${(el.h / data.height) * 100}%`,
                  background: el.type === "text" ? "transparent" : el.bg || el.color,
                  color: el.color, borderRadius: el.type === "circle" ? "50%" : el.radius ? `${(el.radius / data.width) * 100}cqw` : 0,
                  fontSize: el.type === "text" ? cqw(el.fontSize || 32) : undefined,
                  fontWeight: el.fontWeight || 400, lineHeight: 1.2, whiteSpace: "pre-wrap", overflow: "hidden",
                  cursor: "move", outline: selectedId === el.id ? "2px dashed #2563eb" : "none", outlineOffset: 2,
                  display: "flex", alignItems: "flex-start", padding: el.type === "text" ? `${(8 / data.width) * 100}cqw` : 0,
                  boxSizing: "border-box",
                }}
              >
                {el.type === "text" ? el.text : null}
              </div>
            ))}
            {!data.elements.length ? (
              <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "#64748b", textAlign: "center", padding: 20 }}>
                <div><Icon name="studio" size={28} /><p style={{ fontSize: 14, marginTop: 8 }}>Add text or a shape to start your design.</p></div>
              </div>
            ) : null}
          </div>
          <p className="tiny muted" style={{ marginTop: 6 }}>Drag elements to move them. Select an element to edit its properties. Export creates a 2× PNG at {data.width * 2}×{data.height * 2}.</p>
        </div>

        <div className="stack">
          <div className="card card-pad">
            <strong className="small">Layers</strong>
            <div className="stack-sm" style={{ marginTop: 8 }}>
              {[...data.elements].reverse().map((el) => (
                <button key={el.id} type="button" onClick={() => setSelectedId(el.id)} className="row small" style={{ background: selectedId === el.id ? "var(--blue-soft)" : "transparent", border: "1px solid var(--line)", borderRadius: 7, padding: "4px 7px", cursor: "pointer", textAlign: "left" }}>
                  <Icon name={el.type === "text" ? "edit" : "grid"} size={13} />
                  <span className="truncate">{el.type === "text" ? el.text || "Text" : el.type}</span>
                </button>
              ))}
              {!data.elements.length ? <span className="tiny muted">No layers yet.</span> : null}
            </div>
          </div>
          {selected ? (
            <div className="card card-pad stack-sm">
              <strong className="small">Selected {selected.type}</strong>
              {selected.type === "text" ? (
                <>
                  <div><label htmlFor="el-text">Text</label><textarea id="el-text" rows={3} value={selected.text || ""} onChange={(e) => updateEl(selected.id, { text: e.target.value })} /></div>
                  <div className="form-grid">
                    <div><label htmlFor="fs">Size</label><input id="fs" type="number" value={selected.fontSize || 32} min={8} max={200} onChange={(e) => updateEl(selected.id, { fontSize: Number(e.target.value) })} /></div>
                    <div><label htmlFor="fw">Weight</label><select id="fw" value={selected.fontWeight || 400} onChange={(e) => updateEl(selected.id, { fontWeight: Number(e.target.value) })}><option value={400}>Regular</option><option value={600}>Semibold</option><option value={700}>Bold</option></select></div>
                  </div>
                  <div><label htmlFor="tc">Text colour</label><input id="tc" type="color" value={selected.color} onChange={(e) => updateEl(selected.id, { color: e.target.value })} style={{ height: 32, padding: 2 }} /></div>
                </>
              ) : (
                <>
                  <div><label htmlFor="sc">Fill colour</label><input id="sc" type="color" value={selected.bg || selected.color} onChange={(e) => updateEl(selected.id, { bg: e.target.value })} style={{ height: 32, padding: 2 }} /></div>
                  <div><label htmlFor="sr">Corner radius</label><input id="sr" type="range" min={0} max={100} value={selected.radius || 0} onChange={(e) => updateEl(selected.id, { radius: Number(e.target.value) })} /></div>
                </>
              )}
              <div className="form-grid">
                <div><label htmlFor="px">X</label><input id="px" type="number" value={Math.round(selected.x)} onChange={(e) => updateEl(selected.id, { x: Number(e.target.value) })} /></div>
                <div><label htmlFor="py">Y</label><input id="py" type="number" value={Math.round(selected.y)} onChange={(e) => updateEl(selected.id, { y: Number(e.target.value) })} /></div>
                <div><label htmlFor="pw">Width</label><input id="pw" type="number" value={Math.round(selected.w)} onChange={(e) => updateEl(selected.id, { w: Math.max(20, Number(e.target.value)) })} /></div>
                <div><label htmlFor="ph">Height</label><input id="ph" type="number" value={Math.round(selected.h)} onChange={(e) => updateEl(selected.id, { h: Math.max(20, Number(e.target.value)) })} /></div>
              </div>
              <div className="row">
                <button className="btn btn-sm" type="button" onClick={duplicate}><Icon name="plus" /> Duplicate</button>
                <button className="btn btn-sm" type="button" onClick={() => layer(1)}>Front</button>
                <button className="btn btn-sm" type="button" onClick={() => layer(-1)}>Back</button>
              </div>
              <button className="btn btn-sm btn-danger" type="button" onClick={remove}><Icon name="trash" /> Delete element</button>
            </div>
          ) : <div className="card card-pad tiny muted">Select an element to edit its position, size, and colour.</div>}
        </div>
      </div>
    </div>
  );
}
