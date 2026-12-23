import Link from "next/link";
import { all, one } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";
import {
  createClassroomRoutine,
  notifyClassroomRoutine,
  organizeClassroomRoutine,
  reviewClassroomRoutine,
  shareClassroomRoutine,
  updateClassroomRoutine,
} from "@/app/actions/classroom-routines";
import {
  CLASSROOM_ROUTINE_APP,
  ROUTINE_AUDIENCES,
  ROUTINE_CATEGORIES,
  ROUTINE_STATUSES,
  parseRoutineMeta,
  routineAudienceLabel,
  routineCategory,
  routineStatus,
  routineStatusTone,
  type ClassroomRoutine,
  type RoutineStatus,
} from "@/lib/classroom-routines";
import { Alert, Badge, Card, CardHeader, Empty, Field, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";

type Props = {
  user: SessionUser;
  cls: { id: string; name: string };
  role: "teacher" | "student" | "parent" | "observer" | null;
  canManage: boolean;
  params: {
    routine?: string;
    q?: string;
    category?: string;
    status?: string;
    created?: string;
    updated?: string;
    organized?: string;
    shared?: string;
    reviewed?: string;
    notified?: string;
    error?: string;
  };
};

type AuditRow = { id: string; action: string; created_at: string; actor_name: string | null };

function filterHref(params: Props["params"], classId: string, routineId: string): string {
  const query = new URLSearchParams({ routine: routineId });
  if (params.q) query.set("q", params.q);
  if (params.category) query.set("category", params.category);
  if (params.status) query.set("status", params.status);
  return `/classroom/${classId}/routines?${query.toString()}`;
}

function RoutineFields({ row }: { row?: ClassroomRoutine }) {
  const meta = row ? parseRoutineMeta(row.meta) : {};
  return (
    <>
      <Field label="Routine title" htmlFor="routine_title" required>
        <input id="routine_title" name="title" required maxLength={160} defaultValue={row?.title || ""} placeholder="Start of class" />
      </Field>
      <div className="form-grid">
        <Field label="Category" htmlFor="routine_category">
          <select id="routine_category" name="category" defaultValue={meta.category || routineCategory(row?.subtitle)}>
            {ROUTINE_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
          </select>
        </Field>
        <Field label="When" htmlFor="routine_schedule" hint="Optional. Example: first five minutes.">
          <input id="routine_schedule" name="schedule" maxLength={160} defaultValue={meta.schedule || ""} placeholder="First five minutes" />
        </Field>
      </div>
      <Field label="Instructions" htmlFor="routine_body" required>
        <textarea id="routine_body" name="body" rows={6} required maxLength={8000} defaultValue={row?.body || ""} placeholder="Write the steps a student or family should follow." />
      </Field>
      <Field label="Audience" htmlFor="routine_audience">
        <select id="routine_audience" name="audience" defaultValue={row?.visibility || "class"}>
          {ROUTINE_AUDIENCES.map((audience) => <option key={audience.value} value={audience.value}>{audience.label}</option>)}
        </select>
      </Field>
      <label className="check"><input type="checkbox" name="pinned" defaultChecked={!!meta.pinned} /> Pin this routine to the top</label>
    </>
  );
}

export async function ClassRoutineBoard({ user, cls, role, canManage, params }: Props) {
  const q = (params.q || "").trim().toLowerCase();
  const category = ROUTINE_CATEGORIES.includes((params.category || "") as (typeof ROUTINE_CATEGORIES)[number])
    ? params.category || ""
    : "";
  const rawStatus = ROUTINE_STATUSES.includes((params.status || "") as RoutineStatus) ? params.status || "" : "";
  const status = rawStatus ? routineStatus(rawStatus) : "";
  const selectedId = params.routine || "";

  const where = ["r.app = ?", "r.school_id = ?", "r.meta::jsonb ->> 'class_id' = ?"];
  const args: unknown[] = [CLASSROOM_ROUTINE_APP, user.school_id, cls.id];
  if (!canManage) {
    where.push("r.status = 'published'");
    if (role === "student") where.push("r.visibility = 'class'");
    else if (role === "parent") where.push("(r.visibility = 'class' OR r.visibility = 'families')");
    else where.push("1 = 0");
  }
  if (q) {
    where.push("(lower(r.title) LIKE ? OR lower(r.body) LIKE ? OR lower(r.subtitle) LIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (category) { where.push("r.subtitle = ?"); args.push(category); }
  if (status && canManage) { where.push("r.status = ?"); args.push(status); }

  const rows = await all<ClassroomRoutine>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE((r.meta::jsonb ->> 'pinned')::boolean, false) DESC, r.updated_at DESC LIMIT 120`,
    ...args
  );
  const selected = selectedId ? rows.find((row) => row.id === selectedId) : undefined;
  const meta = selected ? parseRoutineMeta(selected.meta) : null;

  const counts = canManage
    ? await one<{ total: number; published: number; draft: number; pinned: number }>(
      `SELECT COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status = 'published')::int AS published,
         COUNT(*) FILTER (WHERE status = 'draft')::int AS draft,
         COUNT(*) FILTER (WHERE COALESCE((meta::jsonb ->> 'pinned')::boolean, false))::int AS pinned
       FROM records WHERE app = ? AND school_id = ? AND meta::jsonb ->> 'class_id' = ?`,
      CLASSROOM_ROUTINE_APP, user.school_id, cls.id
    ) || { total: 0, published: 0, draft: 0, pinned: 0 }
    : { total: rows.length, published: rows.length, draft: 0, pinned: rows.filter((row) => parseRoutineMeta(row.meta).pinned).length };

  const history = canManage && selected
    ? await all<AuditRow>(
      `SELECT a.id, a.action, a.created_at, u.name AS actor_name
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.target = ? AND a.action LIKE 'classroom_routine.%'
       ORDER BY a.created_at DESC LIMIT 30`,
      user.school_id, selected.id
    )
    : [];

  const exportQuery = new URLSearchParams();
  if (q) exportQuery.set("q", params.q || "");
  if (category) exportQuery.set("category", category);
  if (status) exportQuery.set("status", status);

  const message = params.created ? "Routine created as a draft."
    : params.updated ? "Routine updated."
      : params.organized ? "Routine organization updated."
        : params.shared ? "Routine audience updated."
          : params.reviewed ? "Review decision saved."
            : params.notified ? `Routine notification sent to ${params.notified} people.`
              : "";

  return (
    <div className="stack">
      {message ? <Alert tone="success">{message}</Alert> : null}
      {params.error ? <Alert tone="danger">{params.error}</Alert> : null}

      <div className="grid grid-4">
        <Stat label="Routines" value={counts.total} hint="This class" icon="classroom" />
        <Stat label="Published" value={counts.published} hint={canManage ? "Visible to the selected audience" : "Visible to you"} icon="checkCircle" tone="green" />
        <Stat label="Drafts" value={counts.draft} hint={canManage ? "Need review" : "Staff working copies"} icon="notes" tone={counts.draft ? "amber" : "blue"} />
        <Stat label="Pinned" value={counts.pinned} hint="Shown first" icon="star" tone="purple" />
      </div>

      <Card>
        <CardHeader
          title="Class routine library"
          subtitle={canManage
            ? "Create the steps that make class time predictable. Publish what students and families need to see."
            : "Published routines for this class. Staff can update the steps when the class plan changes."}
          action={canManage ? <a className="btn btn-sm" href={`/api/classroom/${encodeURIComponent(cls.id)}/routines/export?${exportQuery.toString()}`}><Icon name="download" /> Export CSV</a> : null}
        />
        <form method="get" action={`/classroom/${cls.id}/routines`} className="card-body row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
          <div style={{ flex: "1 1 220px" }}>
            <Field label="Search" htmlFor="routine_search"><input id="routine_search" name="q" defaultValue={params.q || ""} placeholder="Title, instructions or category" /></Field>
          </div>
          <div style={{ flex: "0 1 170px" }}>
            <Field label="Category" htmlFor="routine_filter_category">
              <select id="routine_filter_category" name="category" defaultValue={category}>
                <option value="">All categories</option>
                {ROUTINE_CATEGORIES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
              </select>
            </Field>
          </div>
          {canManage ? (
            <div style={{ flex: "0 1 150px" }}>
              <Field label="Status" htmlFor="routine_filter_status">
                <select id="routine_filter_status" name="status" defaultValue={status}>
                  <option value="">All statuses</option>
                  {ROUTINE_STATUSES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                </select>
              </Field>
            </div>
          ) : null}
          <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
          <Link href={`/classroom/${cls.id}/routines`} className="btn" style={{ marginBottom: 13 }}>Clear</Link>
        </form>
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title={q || category || status ? "Matching routines" : "All routines"} subtitle={`${rows.length} shown`} />
            {rows.length ? (
              <div className="list">
                {rows.map((row) => {
                  const item = parseRoutineMeta(row.meta);
                  return (
                    <Link key={row.id} href={filterHref(params, cls.id, row.id)} className="list-item" style={{ textDecoration: "none", color: "inherit", alignItems: "flex-start", background: selected?.id === row.id ? "var(--surface-2)" : undefined }}>
                      <div className="list-icon"><Icon name={item.pinned ? "star" : "classroom"} /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong className="small">{row.title}</strong>
                          {item.pinned ? <Badge tone="purple">Pinned</Badge> : null}
                          <Badge tone={routineStatusTone(row.status) as "green" | "amber" | "red" | "default"}>{row.status}</Badge>
                          <Badge>{routineAudienceLabel(row.visibility)}</Badge>
                        </div>
                        <div className="sub truncate">{item.category || row.subtitle || "Other"}{item.schedule ? ` · ${item.schedule}` : ""}</div>
                        <div className="tiny muted">Updated {formatDate(row.updated_at)} · {row.owner_name || "Class staff"}</div>
                      </div>
                      <Icon name="chevron-right" className="muted" />
                    </Link>
                  );
                })}
              </div>
            ) : <Empty icon="classroom" title="No routines match" message={canManage ? "Create the first routine for this class." : "Your class has not published a routine yet."} />}
          </Card>

          {canManage && selected ? (
            <Card>
              <CardHeader title="Routine history" subtitle="Recorded changes for this routine" />
              {history.length ? (
                <div className="list">
                  {history.map((entry) => (
                    <div key={entry.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="activity" /></div>
                      <div><div className="title tiny">{entry.action}</div><div className="sub">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div></div>
                    </div>
                  ))}
                </div>
              ) : <div className="card-body small muted">No history entries yet.</div>}
            </Card>
          ) : null}
        </div>

        <div className="stack">
          {selected ? (
            <>
              <Card>
                <CardHeader
                  title={selected.title}
                  subtitle={`${meta?.category || selected.subtitle || "Other"} · ${routineAudienceLabel(selected.visibility)}`}
                  action={<Badge tone={routineStatusTone(selected.status) as "green" | "amber" | "red" | "default"}>{selected.status}</Badge>}
                />
                <div className="card-body stack-sm">
                  <div className="row wrap" style={{ gap: 6 }}>
                    {meta?.schedule ? <Badge tone="blue">{meta.schedule}</Badge> : null}
                    {meta?.pinned ? <Badge tone="purple">Pinned</Badge> : null}
                  </div>
                  <p className="small" style={{ whiteSpace: "pre-wrap", lineHeight: 1.65 }}>{selected.body || "No instructions recorded."}</p>
                  <div className="tiny muted">Updated {formatDateTime(selected.updated_at)} · {selected.owner_name || "Class staff"}</div>
                  {meta?.review_note ? <Alert tone="info" title="Review note">{meta.review_note}</Alert> : null}
                </div>
              </Card>

              {canManage ? (
                <>
                  <Card>
                    <CardHeader title="Edit routine" subtitle="Publishing again requires a review after an edit." />
                    <form action={updateClassroomRoutine}>
                      <div className="card-body stack-sm">
                        <input type="hidden" name="intent" value="update_routine" />
                        <input type="hidden" name="class_id" value={cls.id} />
                        <input type="hidden" name="routine_id" value={selected.id} />
                        <RoutineFields row={selected} />
                        <button className="btn btn-primary" type="submit"><Icon name="save" /> Save changes</button>
                      </div>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="Review and publish" subtitle="Only class staff can publish a routine." />
                    <form action={reviewClassroomRoutine}>
                      <div className="card-body stack-sm">
                        <input type="hidden" name="intent" value="review_routine" />
                        <input type="hidden" name="class_id" value={cls.id} />
                        <input type="hidden" name="routine_id" value={selected.id} />
                        <Field label="Status" htmlFor="routine_review_status">
                          <select id="routine_review_status" name="status" defaultValue={selected.status}>
                            {ROUTINE_STATUSES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                          </select>
                        </Field>
                        <Field label="Review note" htmlFor="routine_review_note" hint="Optional. Shown with the routine.">
                          <textarea id="routine_review_note" name="review_note" rows={2} maxLength={2000} defaultValue={meta?.review_note || ""} />
                        </Field>
                        <button className="btn btn-primary" type="submit"><Icon name="check" /> Save review</button>
                      </div>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="Share and notify" subtitle="Share controls who can read it. Notify sends an in-app alert." />
                    <form action={shareClassroomRoutine} className="card-body stack-sm">
                      <input type="hidden" name="intent" value="share_routine" />
                      <input type="hidden" name="class_id" value={cls.id} />
                      <input type="hidden" name="routine_id" value={selected.id} />
                      <Field label="Audience" htmlFor="routine_share_audience">
                        <select id="routine_share_audience" name="audience" defaultValue={selected.visibility}>
                          {ROUTINE_AUDIENCES.map((audience) => <option key={audience.value} value={audience.value}>{audience.label}</option>)}
                        </select>
                      </Field>
                      <button className="btn" type="submit"><Icon name="share" /> Update audience</button>
                    </form>
                    <form action={notifyClassroomRoutine} className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                      <input type="hidden" name="intent" value="notify_routine" />
                      <input type="hidden" name="class_id" value={cls.id} />
                      <input type="hidden" name="routine_id" value={selected.id} />
                      <button className="btn btn-primary" type="submit" disabled={selected.status !== "published"}><Icon name="bell" /> Notify {routineAudienceLabel(selected.visibility)}</button>
                      <p className="hint">In-app delivery only. Publish before notifying.</p>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="Organize" />
                    <form action={organizeClassroomRoutine} className="card-body">
                      <input type="hidden" name="intent" value="organize_routine" />
                      <input type="hidden" name="class_id" value={cls.id} />
                      <input type="hidden" name="routine_id" value={selected.id} />
                      <button className="btn" type="submit"><Icon name="star" /> {meta?.pinned ? "Unpin routine" : "Pin routine"}</button>
                    </form>
                  </Card>
                </>
              ) : (
                <Card><div className="card-body small muted">This is a published class routine. Ask your teacher if a step is unclear.</div></Card>
              )}
            </>
          ) : canManage ? (
            <Card>
              <CardHeader title="Create a routine" subtitle="Save a draft, review it, then publish it for students and families." />
              <form action={createClassroomRoutine}>
                <div className="card-body stack-sm">
                  <input type="hidden" name="intent" value="create_routine" />
                  <input type="hidden" name="class_id" value={cls.id} />
                  <RoutineFields />
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create draft</button>
                </div>
              </form>
            </Card>
          ) : <Card><Empty icon="classroom" title="Choose a routine" message="Open a published routine from the list." /></Card>}
          <Card><div className="card-body"><div className="credit"><Icon name="shield" size={12} /> Class-scoped routines · Made By Anyel Gonzalez</div></div></Card>
        </div>
      </div>
    </div>
  );
}
