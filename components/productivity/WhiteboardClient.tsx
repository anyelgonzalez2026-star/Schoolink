"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { saveBoardAction } from "@/app/actions/productivity";
import type { BoardData, BoardStroke } from "./types";

const COLORS = ["#0f172a", "#2563eb", "#0e7490", "#15803d", "#b45309", "#be123c", "#7c3aed"];

export function WhiteboardClient({ id, initialTitle, initialData }: { id: string | null; initialTitle: string; initialData: BoardData }) {
  const [boardId, setBoardId] = useState(id);
  const [title, setTitle] = useState(initialTitle);
  const [strokes, setStrokes] = useState<BoardStroke[]>(initialData.strokes || []);
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(4);
  const [eraser, setEraser] = useState(false);
  const [grid, setGrid] = useState(true);
  const [status, setStatus] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const current = useRef<BoardStroke | null>(null);
  const drawing = useRef(false);

  function redraw(next: BoardStroke[] = strokes) {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.floor(rect.width * dpr) || canvas.height !== Math.floor(rect.height * dpr)) {
      canvas.width = Math.floor(rect.width * dpr);
      canvas.height = Math.floor(rect.height * dpr);
    }
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    for (const stroke of next) {
      ctx.globalCompositeOperation = stroke.erase ? "destination-out" : "source-over";
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = Math.max(1, (stroke.size / 1000) * rect.width);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      stroke.points.forEach(([x, y], i) => {
        const px = x * rect.width;
        const py = y * rect.height;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  }

  useEffect(() => {
    redraw();
    const onResize = () => redraw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { redraw(strokes); }, [strokes, grid]);

  function point(e: React.PointerEvent) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return [0, 0] as [number, number];
    return [Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)), Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))] as [number, number];
  }

  function start(e: React.PointerEvent) {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drawing.current = true;
    current.current = { color, size, erase: eraser, points: [point(e)] };
    redraw([...strokes, current.current]);
  }
  function move(e: React.PointerEvent) {
    if (!drawing.current || !current.current) return;
    current.current.points.push(point(e));
    redraw([...strokes, current.current]);
  }
  function end() {
    if (!drawing.current) return;
    drawing.current = false;
    if (current.current && current.current.points.length > 1) {
      const stroke = current.current;
      setStrokes((prev) => [...prev, stroke]);
      setStatus("dirty");
    }
    current.current = null;
  }

  async function save() {
    setStatus("saving");
    try {
      const res = await saveBoardAction(boardId, title, { strokes });
      setBoardId(res.id);
      setStatus("saved");
      const url = new URL(window.location.href);
      url.searchParams.set("board", res.id);
      url.searchParams.delete("new");
      window.history.replaceState({}, "", url.toString());
    } catch { setStatus("error"); }
  }

  return (
    <div>
      <div className="row-between wrap mb-2" style={{ gap: 8 }}>
        <input value={title} onChange={(e) => { setTitle(e.target.value); setStatus("dirty"); }} aria-label="Board title" style={{ border: 0, background: "transparent", fontSize: 20, fontWeight: 680, maxWidth: 360, padding: 0 }} />
        <div className="row">
          <span className={`badge ${status === "saved" ? "badge-green" : status === "error" ? "badge-red" : "badge-amber"}`}>{status === "saved" ? "Saved" : status === "saving" ? "Saving…" : status === "error" ? "Save failed" : "Unsaved"}</span>
          <button className="btn btn-sm btn-primary" type="button" onClick={save}><Icon name="save" /> Save board</button>
        </div>
      </div>
      <div className="canvas-tools">
        <button type="button" className={`btn btn-sm ${!eraser ? "btn-dark" : ""}`} onClick={() => setEraser(false)}><Icon name="edit" /> Pen</button>
        <button type="button" className={`btn btn-sm ${eraser ? "btn-dark" : ""}`} onClick={() => setEraser(true)}><Icon name="trash" /> Eraser</button>
        <span className="toolbar-sep" />
        {COLORS.map((c) => <button key={c} type="button" className={`swatch ${color === c && !eraser ? "active" : ""}`} style={{ background: c }} onClick={() => { setColor(c); setEraser(false); }} aria-label={`Colour ${c}`} />)}
        <span className="toolbar-sep" />
        <label htmlFor="pen-size" style={{ margin: 0 }}>Size</label>
        <input id="pen-size" type="range" min={1} max={24} value={size} onChange={(e) => setSize(Number(e.target.value))} style={{ width: 90 }} />
        <button type="button" className="btn btn-sm" onClick={() => { setStrokes((s) => s.slice(0, -1)); setStatus("dirty"); }}><Icon name="arrowLeft" /> Undo</button>
        <button type="button" className="btn btn-sm" onClick={() => { if (confirm("Clear this board?")) { setStrokes([]); setStatus("dirty"); } }}>Clear</button>
        <span className="spacer" />
        <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> Grid</label>
      </div>
      <div
        ref={containerRef}
        style={{
          position: "relative", width: "100%", height: "62vh", background: "#ffffff", border: "1px solid var(--line)", borderRadius: 12,
          overflow: "hidden", touchAction: "none", boxShadow: "var(--shadow)",
          backgroundImage: grid ? "linear-gradient(#e8eef7 1px, transparent 1px), linear-gradient(90deg, #e8eef7 1px, transparent 1px)" : undefined,
          backgroundSize: "24px 24px",
        }}
      >
        <canvas
          ref={canvasRef}
          style={{ position: "absolute", inset: 0, cursor: eraser ? "cell" : "crosshair" }}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerLeave={end}
          aria-label="Drawing canvas"
        />
      </div>
      <div className="row-between tiny muted" style={{ marginTop: 6 }}>
        <span>Drawing uses normalized points, so the board keeps its shape on any screen.</span>
        <span>{strokes.length} strokes</span>
      </div>
    </div>
  );
}
