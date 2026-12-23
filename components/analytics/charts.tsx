import type { CSSProperties } from "react";

export function BarChart({ data, suffix = "", height = 220 }: { data: Array<{ label: string; value: number }>; suffix?: string; height?: number }) {
  const width = 720;
  const labelW = 190;
  const valueW = 64;
  const rowH = Math.max(26, Math.min(38, (height - 12) / Math.max(1, data.length)));
  const chartH = Math.max(60, data.length * rowH + 12);
  const max = Math.max(1, ...data.map((d) => d.value));
  const barW = width - labelW - valueW - 12;
  return (
    <svg viewBox={`0 0 ${width} ${chartH}`} width="100%" role="img" aria-label="Bar chart">
      {data.map((d, i) => {
        const y = i * rowH + 6;
        const w = Math.max(2, (d.value / max) * barW);
        return (
          <g key={`${d.label}-${i}`}>
            <text x={0} y={y + 15} fontSize="11" fill="var(--text-2)">{d.label.length > 27 ? `${d.label.slice(0, 26)}…` : d.label}</text>
            <rect x={labelW} y={y + 3} width={barW} height={16} rx={5} fill="var(--line)" opacity="0.55" />
            <rect x={labelW} y={y + 3} width={w} height={16} rx={5} fill={i % 3 === 0 ? "#2563eb" : i % 3 === 1 ? "#0e7490" : "#6d28d9"} />
            <text x={width} y={y + 15} fontSize="11" textAnchor="end" fill="var(--text-2)" fontWeight="600">{Math.round(d.value)}{suffix}</text>
          </g>
        );
      })}
      {!data.length ? <text x={width / 2} y={40} textAnchor="middle" fontSize="12" fill="var(--text-2)">No data in this range</text> : null}
    </svg>
  );
}

export function TrendChart({ points }: { points: Array<{ week: string; grade: number | null; attendance: number | null }> }) {
  const width = 720;
  const height = 220;
  const pad = { left: 38, right: 18, top: 18, bottom: 34 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const x = (i: number) => pad.left + (points.length <= 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v: number) => pad.top + plotH - (Math.max(0, Math.min(100, v)) / 100) * plotH;
  const line = (key: "grade" | "attendance") => points
    .map((p, i) => (p[key] == null ? null : `${x(i)},${y(p[key] as number)}`))
    .filter((v): v is string => !!v)
    .join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label="Trend chart">
      {[0, 25, 50, 75, 100].map((v) => (
        <g key={v}>
          <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth="1" />
          <text x={pad.left - 8} y={y(v) + 4} textAnchor="end" fontSize="10" fill="var(--text-2)">{v}%</text>
        </g>
      ))}
      <polyline points={line("grade")} fill="none" stroke="#2563eb" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
      <polyline points={line("attendance")} fill="none" stroke="#0e7490" strokeWidth="2.5" strokeDasharray="5 4" strokeLinejoin="round" strokeLinecap="round" />
      {points.map((p, i) => (
        <g key={p.week}>
          {p.grade != null ? <circle cx={x(i)} cy={y(p.grade)} r="3" fill="#2563eb" /> : null}
          {p.attendance != null ? <circle cx={x(i)} cy={y(p.attendance)} r="3" fill="#0e7490" /> : null}
          {i % Math.max(1, Math.ceil(points.length / 6)) === 0 ? <text x={x(i)} y={height - 12} textAnchor="middle" fontSize="9" fill="var(--text-2)">{p.week.slice(5)}</text> : null}
        </g>
      ))}
      {!points.length ? <text x={width / 2} y={height / 2} textAnchor="middle" fontSize="12" fill="var(--text-2)">No trend data in this range</text> : null}
      <g transform={`translate(${pad.left}, 6)`}>
        <line x1="0" x2="16" y1="0" y2="0" stroke="#2563eb" strokeWidth="2.5" /><text x="21" y="4" fontSize="10" fill="var(--text-2)">Grade</text>
        <line x1="70" x2="86" y1="0" y2="0" stroke="#0e7490" strokeWidth="2.5" strokeDasharray="5 4" /><text x="91" y="4" fontSize="10" fill="var(--text-2)">Attendance</text>
      </g>
    </svg>
  );
}

export function Ring({ value, label, detail }: { value: number | null; label: string; detail?: string }) {
  const v = value == null ? 0 : Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
      <div className="ring" style={{ "--p": v, width: 78, height: 78 } as CSSProperties} data-label={value == null ? "—" : `${v}%`} />
      <div><strong className="small">{label}</strong><div className="tiny muted">{detail || (value == null ? "No data" : "Role-scoped measure")}</div></div>
    </div>
  );
}
