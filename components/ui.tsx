import Link from "next/link";
import type { ReactNode, CSSProperties } from "react";
import { Icon, type IconName } from "./icons";
import { initials } from "@/lib/utils";

export function PageHeader({ eyebrow, title, subtitle, actions }: { eyebrow?: string; title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        {eyebrow ? <div className="page-eyebrow">{eyebrow}</div> : null}
        <h1 className="page-title">{title}</h1>
        {subtitle ? <p className="page-sub">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}

export function Card({ children, className, id, style }: { children: ReactNode; className?: string; id?: string; style?: CSSProperties }) {
  return <section className={`card ${className ?? ""}`} id={id} style={style}>{children}</section>;
}

export function CardHeader({ title, subtitle, action }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card-head">
      <div>
        <h2>{title}</h2>
        {subtitle ? <div className="sub">{subtitle}</div> : null}
      </div>
      {action}
    </div>
  );
}

export function Stat({ label, value, hint, icon, tone = "blue" }: { label: string; value: ReactNode; hint?: ReactNode; icon?: IconName; tone?: "blue" | "green" | "amber" | "purple" | "red" }) {
  return (
    <div className="stat">
      {icon ? <div className={`stat-icon ${tone}`}><Icon name={icon} /></div> : null}
      <div style={{ minWidth: 0 }}>
        <div className="stat-label">{label}</div>
        <div className="stat-value">{value}</div>
        {hint ? <div className="stat-hint">{hint}</div> : null}
      </div>
    </div>
  );
}

export function Badge({ children, tone = "default", dot }: { children: ReactNode; tone?: "default" | "blue" | "green" | "amber" | "red" | "purple" | "navy"; dot?: string }) {
  return <span className={`badge ${tone === "default" ? "" : `badge-${tone}`}`}>{dot ? <span className="dot" style={{ background: dot }} /> : null}{children}</span>;
}

export function Avatar({ name, color = "#2563eb", size = "" }: { name: string; color?: string | null; size?: "" | "sm" | "lg" | "xl" }) {
  return <span className={`avatar ${size}`} style={{ background: color || "#2563eb" }} aria-hidden="true">{initials(name || "?")}</span>;
}

export function Empty({ icon = "info", title, message, action }: { icon?: IconName; title: string; message?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon"><Icon name={icon} size={20} /></div>
      <h3>{title}</h3>
      {message ? <p>{message}</p> : null}
      {action}
    </div>
  );
}

export function Field({ label, htmlFor, children, hint, required }: { label: string; htmlFor?: string; children: ReactNode; hint?: string; required?: boolean }) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}{required ? <span style={{ color: "#dc2626" }}> *</span> : null}</label>
      {children}
      {hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}

export function Progress({ value, tone = "blue", label }: { value: number; tone?: "blue" | "green" | "amber" | "red"; label?: string }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div>
      {label ? <div className="row-between tiny muted" style={{ marginBottom: 4 }}><span>{label}</span><span className="strong">{v}%</span></div> : null}
      <div className={`progress ${tone !== "blue" ? tone : ""}`} role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-label={label || "Progress"}><span style={{ width: `${v}%` }} /></div>
    </div>
  );
}

export function Tabs({ items, wrap = false }: { items: Array<{ href: string; label: string; active: boolean; count?: number }>; wrap?: boolean }) {
  return (
    <nav className={`tabs${wrap ? " tabs-wrap" : ""}`} style={wrap ? { flexWrap: "wrap", overflowX: "visible" } : undefined} aria-label="Section tabs">
      {items.map((t) => (
        <Link key={t.href} href={t.href} className={`tab ${t.active ? "active" : ""}`}>
          {t.label}{typeof t.count === "number" ? <span className="badge" style={{ marginLeft: 6 }}>{t.count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

export function Alert({ children, tone = "info", title }: { children: ReactNode; tone?: "info" | "warn" | "danger" | "success"; title?: string }) {
  const icon: IconName = tone === "warn" || tone === "danger" ? "warning" : tone === "success" ? "checkCircle" : "info";
  return (
    <div className={`alert alert-${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <Icon name={icon} />
      <div>{title ? <strong style={{ display: "block", marginBottom: 1 }}>{title}</strong> : null}{children}</div>
    </div>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="row-between" style={{ margin: "20px 0 10px" }}><h2 style={{ fontSize: 15 }}>{children}</h2>{action}</div>;
}

export function DueBadge({ due }: { due: string | null }) {
  if (!due) return <Badge>No due date</Badge>;
  const diff = new Date(due).getTime() - Date.now();
  const days = Math.ceil(diff / 86400000);
  if (diff < 0) return <Badge tone="red">Overdue</Badge>;
  if (days <= 1) return <Badge tone="amber">Due soon</Badge>;
  return <Badge tone="blue">{days} days left</Badge>;
}

export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="table-wrap">{children}</div>;
}

export function IconLink({ href, icon, label }: { href: string; icon: IconName; label: string }) {
  return <Link href={href} className="btn btn-sm"><Icon name={icon} />{label}</Link>;
}
