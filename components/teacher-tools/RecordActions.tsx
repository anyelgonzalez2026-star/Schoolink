import { Badge } from "@/components/ui";
import { Icon } from "@/components/icons";
import { timeAgo } from "@/lib/utils";
import {
  isPinned,
  labelsOf,
  parseTeacherMeta,
  reviewMeta,
  type TeacherRecordLike,
} from "@/lib/teacher-workspace";
import {
  notifyTeacherRecordAction,
  organizeTeacherRecordAction,
  reviewTeacherRecordAction,
  shareTeacherRecordAction,
} from "@/app/actions/teacher-tools-wave11";

type StaffOption = { id: string; name: string; role?: string };
type ClassOption = { id: string; name: string };
type HistoryRow = { action: string; actor_name: string | null; created_at: string };

export function RecordBadges({ rec }: { rec: TeacherRecordLike }) {
  const saved = parseTeacherMeta(rec.meta);
  const review = reviewMeta(rec);
  const labels = labelsOf(rec);
  return (
    <span className="row wrap" style={{ gap: 4 }}>
      {isPinned(rec) ? <Badge tone="amber">Pinned</Badge> : null}
      {review.status ? (
        <Badge tone={review.status === "approved" ? "green" : "amber"}>
          {review.status === "approved" ? "Reviewed" : "Changes requested"}
        </Badge>
      ) : null}
      {labels.map((label) => <Badge key={label}>{label}</Badge>)}
      {saved.archived_at ? <Badge tone="default">Archived</Badge> : null}
    </span>
  );
}

export function RecordActions({
  rec,
  staff,
  classes,
  history,
  returnTo,
}: {
  rec: TeacherRecordLike;
  staff: StaffOption[];
  classes: ClassOption[];
  history: HistoryRow[];
  returnTo: string;
}) {
  const meta = parseTeacherMeta(rec.meta);
  const shared = Array.isArray(meta.shared_with) ? meta.shared_with.map(String) : [];
  const review = reviewMeta(rec);
  return (
    <details className="record-workflow" style={{ marginTop: 8 }}>
      <summary className="btn btn-sm">
        <Icon name="share" size={14} /> Share, review, organize
      </summary>
      <div className="stack-sm" style={{ marginTop: 8, padding: 10, border: "1px solid var(--border)", borderRadius: 10 }}>
        <div className="row wrap" style={{ gap: 6 }}>
          <Badge tone={rec.visibility === "school" ? "purple" : rec.visibility === "class" ? "blue" : "default"}>
            {rec.visibility}
          </Badge>
          <Badge>{shared.length} shared</Badge>
          {review.status ? <Badge tone={review.status === "approved" ? "green" : "amber"}>{review.reviewer || "Reviewer"}: {review.status === "approved" ? "approved" : "changes requested"}</Badge> : null}
        </div>

        <form action={organizeTeacherRecordAction} className="row wrap" style={{ gap: 6 }}>
          <input type="hidden" name="app" value={rec.app} />
          <input type="hidden" name="record_id" value={rec.id} />
          <input type="hidden" name="return_to" value={returnTo} />
          <label className="tiny muted" htmlFor={`org-mode-${rec.id}`}>Organize</label>
          <select id={`org-mode-${rec.id}`} name="mode" defaultValue={isPinned(rec) ? "unpin" : "pin"} aria-label="Organize mode" style={{ width: 130 }}>
            <option value="pin">Pin</option>
            <option value="unpin">Unpin</option>
            <option value="labels">Set labels</option>
            <option value="archive">Archive</option>
            <option value="restore">Restore</option>
          </select>
          <input name="labels" defaultValue={labelsOf(rec).join(", ")} placeholder="labels, comma separated" aria-label="Labels" style={{ flex: 1, minWidth: 140 }} />
          <button className="btn btn-sm" type="submit">Apply</button>
        </form>

        <form action={shareTeacherRecordAction} className="stack-sm">
          <input type="hidden" name="app" value={rec.app} />
          <input type="hidden" name="record_id" value={rec.id} />
          <input type="hidden" name="return_to" value={returnTo} />
          <div className="form-grid">
            <label className="field"><span className="label">Share with</span>
              <select name="audience" defaultValue="staff" aria-label="Share audience">
                <option value="staff">Selected staff</option>
                <option value="class">Class teaching team</option>
                <option value="school">All school staff</option>
              </select>
            </label>
            <label className="field"><span className="label">Class (for class share)</span>
              <select name="class_id" defaultValue={String(meta.class_id || "")} aria-label="Share class">
                <option value="">No class</option>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          </div>
          <label className="field"><span className="label">Staff</span>
            <select name="staff_ids" multiple defaultValue={shared} size={Math.min(5, Math.max(3, staff.length))} aria-label="Share with staff">
              {staff.filter((s) => s.id !== rec.owner_id).map((s) => <option key={s.id} value={s.id}>{s.name}{s.role ? ` — ${s.role.replace("_", " ")}` : ""}</option>)}
            </select>
          </label>
          <label className="field"><span className="label">Message</span>
            <input name="message" maxLength={500} placeholder="What should colleagues know?" aria-label="Share message" />
          </label>
          <button className="btn btn-sm btn-primary" type="submit"><Icon name="share" size={14} /> Share record</button>
        </form>

        <form action={notifyTeacherRecordAction} className="row wrap" style={{ gap: 6 }}>
          <input type="hidden" name="app" value={rec.app} />
          <input type="hidden" name="record_id" value={rec.id} />
          <input type="hidden" name="return_to" value={returnTo} />
          <input name="message" placeholder="Send an update notice to shared staff" aria-label="Notice message" style={{ flex: 1, minWidth: 180 }} />
          <button className="btn btn-sm" type="submit"><Icon name="bell" size={14} /> Send notice</button>
        </form>

        <form action={reviewTeacherRecordAction} className="row wrap" style={{ gap: 6 }}>
          <input type="hidden" name="app" value={rec.app} />
          <input type="hidden" name="record_id" value={rec.id} />
          <input type="hidden" name="return_to" value={returnTo} />
          <select name="decision" defaultValue="approved" aria-label="Review decision" style={{ width: 150 }}>
            <option value="approved">Approve</option>
            <option value="changes_requested">Request changes</option>
          </select>
          <input name="note" placeholder="Review note" aria-label="Review note" style={{ flex: 1, minWidth: 140 }} />
          <button className="btn btn-sm" type="submit">Record review</button>
        </form>

        <div>
          <div className="tiny muted" style={{ marginBottom: 4 }}>History</div>
          {history.length ? (
            <div className="stack-sm">
              {history.slice(0, 6).map((h, i) => (
                <div key={`${rec.id}-${i}`} className="tiny muted">{h.action.replaceAll("_", " ")} · {h.actor_name || "Staff"} · {timeAgo(h.created_at)}</div>
              ))}
            </div>
          ) : <div className="tiny muted">No history yet.</div>}
        </div>
      </div>
    </details>
  );
}
