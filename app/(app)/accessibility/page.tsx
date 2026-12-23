import Link from "next/link";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  acknowledgeAccommodation,
  saveAccessibilityProfile,
  saveFocusSetting,
  saveLanguagePreference,
  saveReadingPlan,
  saveAccommodation,
  updateAccommodationStatus,
} from "@/app/actions/accessibility-extra";
import { notifyAccommodationAction, organizeAccommodationAction, shareAccommodationAction } from "@/app/actions/accessibility-wave11";
import { SupportLibrary, type LibraryRow } from "@/components/accessibility/SupportLibrary";
import { LIBRARY_TOPICS, topicByKey } from "@/lib/accessibility-library";
import { classesFor } from "@/lib/queries";
import {
  AccessibilityRuntime,
  ApplyProfileButton,
  FocusTimer,
  LandmarkAudit,
} from "@/components/accessibility/AccessibilityClient";
import { AccessibilityTools } from "@/components/workspace/AccessibilityTools";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs, TableWrap } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";
import {
  ACCESSIBILITY_LANGUAGES,
  ACCOMMODATION_TYPES,
  accommodationType,
  focusFromMeta,
  languageByCode,
  languageFromMeta,
  parseJsonObject,
  profileFromMeta,
  readingPlanFromMeta,
} from "@/lib/accessibility";

export const metadata = { title: "Accessibility" };

const TABS = ["overview", "profile", "accommodations", "library", "language", "focus"] as const;
type Tab = (typeof TABS)[number];

type RecordRow = {
  id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  meta: string | null;
  updated_at: string;
  owner_id: string;
  ack_count?: number;
  acknowledged?: boolean;
};

const MANAGE_ROLES = ["teacher", "assistant", "substitute", "counselor", "admin", "principal"];

export default async function AccessibilityPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; saved?: string; error?: string; acknowledged?: string; topic?: string; q?: string; record?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const tab: Tab = TABS.includes(params.tab as Tab) ? (params.tab as Tab) : "overview";
  const canManage = MANAGE_ROLES.includes(user.role);
  const adminLike = isSchoolAdmin(user) || user.role === "counselor";
  const libraryTopic = topicByKey(params.topic);
  const libraryQuery = (params.q || "").trim();
  const selectedRecord = (params.record || "").trim();
  const accommodationQuery = libraryQuery;
  const canAuthorLibrary = isStaff(user) && !["student", "parent", "district_admin"].includes(user.role);
  const canReviewLibrary = ["admin", "principal", "counselor"].includes(user.role);

  const profileRow = await one<RecordRow>(
    "SELECT id, title, subtitle, body, status, meta, updated_at, owner_id FROM records WHERE app = 'accessibility_profile' AND owner_id = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    user.id, user.school_id
  );
  const languageRow = await one<RecordRow>(
    "SELECT id, title, subtitle, body, status, meta, updated_at, owner_id FROM records WHERE app = 'language_pref' AND owner_id = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    user.id, user.school_id
  );
  const readingRow = await one<RecordRow>(
    "SELECT id, title, subtitle, body, status, meta, updated_at, owner_id FROM records WHERE app = 'reading_plan' AND owner_id = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    user.id, user.school_id
  );
  const focusRow = await one<RecordRow>(
    "SELECT id, title, subtitle, body, status, meta, updated_at, owner_id FROM records WHERE app = 'focus_setting' AND owner_id = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    user.id, user.school_id
  );

  const profile = profileFromMeta(profileRow?.meta, user.locale);
  const language = languageFromMeta(languageRow?.meta, user.locale);
  const reading = readingPlanFromMeta(readingRow?.meta);
  const focus = focusFromMeta(focusRow?.meta);

  let accommodations: RecordRow[] = [];
  let students: Array<{ id: string; name: string; grade_level: string | null }> = [];
  let quizzes: Array<{ id: string; title: string; class_name: string | null }> = [];

  if (tab === "accommodations") {
    if (canManage && user.school_id) {
      students = adminLike
        ? await all<{ id: string; name: string; grade_level: string | null }>(
          "SELECT id, name, grade_level FROM users WHERE school_id = ? AND role = 'student' AND status = 'active' ORDER BY name",
          user.school_id
        )
        : await all<{ id: string; name: string; grade_level: string | null }>(
          `SELECT DISTINCT u.id, u.name, u.grade_level
           FROM users u JOIN enrollments e ON e.user_id = u.id JOIN classes c ON c.id = e.class_id
           WHERE u.school_id = ? AND u.role = 'student' AND u.status = 'active' AND c.archived = 0
             AND (c.teacher_id = ? OR EXISTS (
               SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'
             )) ORDER BY u.name`,
          user.school_id, user.id, user.id
        );
      quizzes = adminLike
        ? await all<{ id: string; title: string; class_name: string | null }>(
          `SELECT q.id, q.title, c.name AS class_name FROM quizzes q LEFT JOIN classes c ON c.id = q.class_id
           WHERE q.school_id = ? ORDER BY q.created_at DESC LIMIT 80`,
          user.school_id
        )
        : await all<{ id: string; title: string; class_name: string | null }>(
          `SELECT q.id, q.title, c.name AS class_name FROM quizzes q LEFT JOIN classes c ON c.id = q.class_id
           WHERE q.school_id = ? AND (q.owner_id = ? OR q.class_id IN (
             SELECT c2.id FROM classes c2 WHERE c2.teacher_id = ? OR EXISTS (
               SELECT 1 FROM enrollments t WHERE t.class_id = c2.id AND t.user_id = ? AND t.role = 'co_teacher'
             )
           )) ORDER BY q.created_at DESC LIMIT 80`,
          user.school_id, user.id, user.id, user.id
        );
      const scope = adminLike ? "1=1" : `EXISTS (
        SELECT 1 FROM enrollments e JOIN classes c ON c.id = e.class_id
        WHERE e.user_id = (r.meta::jsonb ->> 'student_id') AND e.role = 'student' AND c.archived = 0
          AND (c.teacher_id = ? OR EXISTS (
            SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'
          ))
      )`;
      accommodations = await all<RecordRow>(
        `SELECT r.*, (SELECT COUNT(*)::int FROM record_responses rr WHERE rr.record_id = r.id) AS ack_count,
          EXISTS (SELECT 1 FROM record_responses rr WHERE rr.record_id = r.id AND rr.user_id = ?) AS acknowledged
         FROM records r WHERE r.app = 'accommodation' AND r.school_id = ? AND ${scope}
         ORDER BY r.updated_at DESC LIMIT 100`,
        user.id, user.school_id, ...(adminLike ? [] : [user.id, user.id])
      );
    } else if (user.role === "student" && user.school_id) {
      accommodations = await all<RecordRow>(
        `SELECT r.*, (SELECT COUNT(*)::int FROM record_responses rr WHERE rr.record_id = r.id) AS ack_count,
          EXISTS (SELECT 1 FROM record_responses rr WHERE rr.record_id = r.id AND rr.user_id = ?) AS acknowledged
         FROM records r WHERE r.app = 'accommodation' AND r.school_id = ?
           AND (r.meta::jsonb ->> 'student_id') = ? ORDER BY r.updated_at DESC LIMIT 100`,
        user.id, user.school_id, user.id
      );
    } else if (user.role === "parent" && user.school_id) {
      accommodations = await all<RecordRow>(
        `SELECT r.*, (SELECT COUNT(*)::int FROM record_responses rr WHERE rr.record_id = r.id) AS ack_count,
          EXISTS (SELECT 1 FROM record_responses rr WHERE rr.record_id = r.id AND rr.user_id = ?) AS acknowledged
         FROM records r WHERE r.app = 'accommodation' AND r.school_id = ?
           AND (r.meta::jsonb ->> 'student_id') IN (
             SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified'
           ) ORDER BY r.updated_at DESC LIMIT 100`,
        user.id, user.school_id, user.id
      );
    }
  }

  if (tab === "accommodations" && accommodationQuery) {
    const needle = accommodationQuery.toLowerCase();
    accommodations = accommodations.filter((row) => {
      const meta = parseJsonObject(row.meta);
      return [row.title, row.subtitle, row.body, String(meta.student_name || ""), String(meta.type_label || "")]
        .some((value) => String(value || "").toLowerCase().includes(needle));
    });
  }

  let libraryRows: LibraryRow[] = [];
  let libraryAudit: Array<{ id: string; action: string; actor_name: string | null; created_at: string; meta: string | null }> = [];
  let staffMembers: Array<{ id: string; name: string; role: string }> = [];
  let libraryClasses: Array<{ id: string; name: string }> = [];
  let libraryQuizzes: Array<{ id: string; title: string }> = [];

  if ((tab === "library" || tab === "accommodations") && user.school_id) {
    libraryClasses = (await classesFor(user)).map((row) => ({ id: row.id, name: row.name }));
    staffMembers = await all<{ id: string; name: string; role: string }>(
      `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
       AND role IN ('teacher','assistant','substitute','counselor','admin','principal','librarian','it_admin') ORDER BY name`,
      user.school_id
    );
  }

  if (tab === "library" && user.school_id) {
    let scope = "1=0";
    const scopeParams: unknown[] = [];
    if (isSchoolAdmin(user) || user.role === "counselor") {
      scope = "1=1";
    } else if (isStaff(user)) {
      scope = `(r.owner_id = ? OR r.visibility IN ('staff','school')
        OR (r.visibility = 'class' AND (
          EXISTS (SELECT 1 FROM enrollments en WHERE en.user_id = ? AND en.status = 'enrolled'
            AND en.class_id = (r.meta::jsonb ->> 'shared_class_id'))
          OR EXISTS (SELECT 1 FROM classes c WHERE c.id = (r.meta::jsonb ->> 'shared_class_id')
            AND (c.teacher_id = ? OR EXISTS (
              SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'
            )))
        ))
        OR r.meta::jsonb -> 'shared_with' @> jsonb_build_array(?::text))`;
      scopeParams.push(user.id, user.id, user.id, user.id, user.id);
    } else if (user.role === "student") {
      scope = `(r.visibility = 'school'
        OR (r.visibility = 'class' AND EXISTS (
          SELECT 1 FROM enrollments en WHERE en.user_id = ? AND en.status = 'enrolled'
            AND en.class_id = (r.meta::jsonb ->> 'shared_class_id')))
        OR r.meta::jsonb -> 'shared_with' @> jsonb_build_array(?::text))`;
      scopeParams.push(user.id, user.id);
    } else if (user.role === "parent") {
      scope = `(r.visibility = 'school'
        OR (r.visibility = 'class' AND EXISTS (
          SELECT 1 FROM parent_links pl JOIN enrollments en ON en.user_id = pl.student_id
          WHERE pl.parent_id = ? AND pl.status = 'verified' AND en.status = 'enrolled'
            AND en.class_id = (r.meta::jsonb ->> 'shared_class_id')))
        OR r.meta::jsonb -> 'shared_with' @> jsonb_build_array(?::text))`;
      scopeParams.push(user.id, user.id);
    }
    libraryRows = await all<LibraryRow>(
      `SELECT r.id, r.title, r.body, r.status, r.visibility, r.meta, r.owner_id, r.updated_at, u.name AS owner_name
       FROM records r LEFT JOIN users u ON u.id = r.owner_id
       WHERE r.app = ? AND r.school_id = ? AND ${scope}
         AND (? = '' OR r.title ILIKE ? OR COALESCE(r.body, '') ILIKE ?)
       ORDER BY COALESCE((r.meta::jsonb ->> 'pinned') = 'true', false) DESC, r.updated_at DESC
       LIMIT 100`,
      libraryTopic.app, user.school_id, ...scopeParams,
      libraryQuery, `%${libraryQuery}%`, `%${libraryQuery}%`
    );
    if (selectedRecord && libraryRows.some((row) => row.id === selectedRecord)) {
      libraryAudit = await all<{ id: string; action: string; actor_name: string | null; created_at: string; meta: string | null }>(
        `SELECT a.id, a.action, a.created_at, a.meta, u.name AS actor_name FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.target = ? AND a.action LIKE 'accessibility.%' ORDER BY a.created_at DESC LIMIT 30`,
        selectedRecord
      );
    }
    libraryQuizzes = adminLike
      ? await all<{ id: string; title: string }>(
        "SELECT id, title FROM quizzes WHERE school_id = ? ORDER BY created_at DESC LIMIT 80", user.school_id
      )
      : await all<{ id: string; title: string }>(
        `SELECT q.id, q.title FROM quizzes q WHERE q.school_id = ? AND (q.owner_id = ? OR q.class_id IN (
           SELECT c.id FROM classes c WHERE c.teacher_id = ? OR EXISTS (
             SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'
           ))) ORDER BY q.created_at DESC LIMIT 80`,
        user.school_id, user.id, user.id, user.id
      );
  }

  const auditRows = tab === "focus" && isStaff(user) && user.school_id
    ? await all<{ id: string; action: string; target: string | null; meta: string | null; created_at: string; actor_name: string | null }>(
      `SELECT a.id, a.action, a.target, a.meta, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.action LIKE 'accessibility.%' ORDER BY a.created_at DESC LIMIT 40`,
      user.school_id
    )
    : [];

  const savedMessage = params.saved === "profile"
    ? "Accessibility profile saved to your account."
    : params.saved === "language"
      ? "Language preference saved."
      : params.saved === "reading"
        ? "Reading plan saved."
        : params.saved === "focus"
          ? "Focus settings saved."
          : params.saved === "created"
            ? "Accessibility resource saved. Share it when it is ready."
            : params.saved === "updated"
              ? "Accessibility resource updated. The change is in its history."
              : params.saved === "organized"
                ? "Library order updated."
                : params.saved === "shared"
                  ? "Resource shared. Selected staff received an in-app notice."
                  : params.saved === "notified"
                    ? "In-app notice sent to the shared audience."
                    : params.saved === "reviewed"
                      ? "Review saved with your decision and note."
                      : params.saved === "deleted"
                        ? "Resource deleted and the deletion was audited."
                        : params.saved === "preset"
                          ? "Preset applied to your own accessibility profile."
                          : params.saved === "accommodation"
            ? "Accommodation saved. Authorized staff can review it; students see only their own support."
            : params.acknowledged
              ? "Support acknowledged."
              : "";

  return (
    <div className="fade-in">
      <AccessibilityRuntime profile={profile} />
      <PageHeader
        eyebrow="Every learner"
        title="Accessibility"
        subtitle="Set reading and focus preferences, review official supports, and check the page for keyboard, landmark and label access. Preferences are private. Accommodations are visible only to the student, verified family, and authorized staff."
        actions={
          <div className="row wrap">
            <Badge tone={profileRow ? "green" : "blue"}>
              <Icon name="accessibility" size={12} /> {profileRow ? "Account profile saved" : "Device tools"}
            </Badge>
            <Link className="btn btn-sm" href="/special-learning">Learning supports</Link>
          </div>
        }
      />
      {savedMessage ? <div className="mb-2"><Alert tone="success">{savedMessage}</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Account profile" value={profileRow ? "Saved" : "Not saved"} hint={profile.updatedAt ? `Updated ${formatDate(profile.updatedAt)}` : "Preview and save to sync devices"} icon="accessibility" tone={profileRow ? "green" : "blue"} />
        <Stat label="Language" value={languageByCode(language.locale).label} hint={`Reading in ${languageByCode(language.readingLanguage).label}`} icon="globe" />
        <Stat label="Reading plan" value={`${reading.dailyMinutes} min`} hint={reading.goal} icon="read" tone="purple" />
        <Stat label="Focus rhythm" value={`${focus.focusMinutes}/${focus.breakMinutes}`} hint="Focus / break minutes" icon="clock" tone="amber" />
      </div>

      <Tabs items={[
        { href: "/accessibility", label: "Overview", active: tab === "overview" },
        { href: "/accessibility?tab=profile", label: "My profile", active: tab === "profile" },
        { href: "/accessibility?tab=accommodations", label: "Accommodations", active: tab === "accommodations" },
        { href: "/accessibility?tab=library", label: "Support library", active: tab === "library" },
        { href: "/accessibility?tab=language", label: "Language & reading", active: tab === "language" },
        { href: "/accessibility?tab=focus", label: "Focus & audit", active: tab === "focus" },
      ]} wrap />

      {tab === "overview" ? (
        <div className="stack">
          <AccessibilityTools />
          <div className="grid grid-wide">
            <Card>
              <CardHeader title="Page landmark and label audit" subtitle="Run a real check against this page. Fix failures before relying on a screen reader." />
              <div className="card-body"><LandmarkAudit /></div>
            </Card>
            <div className="stack">
              <Card>
                <CardHeader title="Keyboard reference" subtitle="These shortcuts are active on this device." />
                <TableWrap>
                  <table className="data">
                    <caption className="sr-only">Keyboard shortcuts</caption>
                    <thead><tr><th scope="col">Action</th><th scope="col">Keys</th></tr></thead>
                    <tbody>
                      <tr><td>Move through controls</td><td><span className="kbd">Tab</span> / <span className="kbd">Shift</span> + <span className="kbd">Tab</span></td></tr>
                      <tr><td>Activate a control</td><td><span className="kbd">Enter</span> or <span className="kbd">Space</span></td></tr>
                      <tr><td>Focus main content</td><td><span className="kbd">Alt</span> + <span className="kbd">1</span></td></tr>
                      <tr><td>Focus accessibility controls</td><td><span className="kbd">Alt</span> + <span className="kbd">2</span></td></tr>
                      <tr><td>Stop speech or dictation</td><td><span className="kbd">Esc</span> / <span className="kbd">Alt</span> + <span className="kbd">S</span></td></tr>
                    </tbody>
                  </table>
                </TableWrap>
              </Card>
              <Card>
                <CardHeader title="What is supported" />
                <div className="card-body stack-sm small">
                  <div className="row-between"><span>Screen-reader landmarks</span><Badge tone="green">Built in</Badge></div>
                  <div className="row-between"><span>Visible keyboard focus</span><Badge tone="green">Built in</Badge></div>
                  <div className="row-between"><span>Text-to-speech</span><Badge tone="green">Device voices</Badge></div>
                  <div className="row-between"><span>Speech input</span><Badge tone="amber">Browser dependent</Badge></div>
                  <div className="row-between"><span>Captions and transcripts</span><Badge tone="red">Provider needed</Badge></div>
                  <p className="tiny muted" style={{ margin: 0 }}>No caption or transcript provider is configured. The page does not claim automatic captions. Use the device or school-approved service.</p>
                </div>
              </Card>
            </div>
          </div>
        </div>
      ) : null}

      {tab === "profile" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="My accessibility profile" subtitle="Saved to your Schoolink account and private to you. Applying it writes the same settings to this browser." />
            <form action={saveAccessibilityProfile}>
              <div className="card-body stack-sm">
                <div className="form-grid">
                  <Field label="Text size" htmlFor="text_size" hint="90% to 140% of your account size. Device controls can go to 160%.">
                    <input id="text_size" name="text_size" type="number" min={90} max={140} step={5} defaultValue={profile.textSize} />
                  </Field>
                  <Field label="Line spacing" htmlFor="line_spacing">
                    <select id="line_spacing" name="line_spacing" defaultValue={String(profile.lineSpacing)}>
                      <option value="1.3">1.3 — tighter</option><option value="1.5">1.5</option><option value="1.65">1.65 — recommended</option><option value="1.9">1.9</option><option value="2.1">2.1</option><option value="2.3">2.3 — widest</option>
                    </select>
                  </Field>
                </div>
                <Field label="Preferred language" htmlFor="profile_locale" hint="Sets the document language and reading direction when applied.">
                  <select id="profile_locale" name="locale" defaultValue={profile.locale}>
                    {ACCESSIBILITY_LANGUAGES.map((entry) => <option key={entry.code} value={entry.code}>{entry.label}{entry.direction === "rtl" ? " (right to left)" : ""}</option>)}
                  </select>
                </Field>
                <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend className="small strong" style={{ marginBottom: 6 }}>Display and focus</legend>
                  <div className="stack-sm">
                    <label className="check"><input type="checkbox" name="wide_font" defaultChecked={profile.wideFont} /> Wide, simple font and letter spacing</label>
                    <label className="check"><input type="checkbox" name="contrast" defaultChecked={profile.contrast} /> High contrast colours</label>
                    <label className="check"><input type="checkbox" name="reduced_motion" defaultChecked={profile.reducedMotion} /> Reduce animation and motion</label>
                    <label className="check"><input type="checkbox" name="focus_mode" defaultChecked={profile.focusMode} /> Focus mode: dim navigation and decoration</label>
                    <label className="check"><input type="checkbox" name="reading_ruler" defaultChecked={profile.readingRuler} /> Reading ruler follows the pointer</label>
                  </div>
                </fieldset>
                <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend className="small strong" style={{ marginBottom: 6 }}>Reading and listening preferences</legend>
                  <div className="stack-sm">
                    <label className="check"><input type="checkbox" name="tts_preferred" defaultChecked={profile.ttsPreferred} /> I prefer text-to-speech when available</label>
                    <label className="check"><input type="checkbox" name="captions_preferred" defaultChecked={profile.captionsPreferred} /> I prefer captions or transcripts when available</label>
                  </div>
                </fieldset>
                <Field label="Private notes" htmlFor="profile_notes" hint="Only you see this. Do not add a diagnosis or sensitive medical detail.">
                  <textarea id="profile_notes" name="notes" rows={3} maxLength={1000} defaultValue={profile.notes} placeholder="What helps you read, focus or take part?" />
                </Field>
                <div className="row wrap">
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save account profile</button>
                  <ApplyProfileButton profile={profile} />
                </div>
                <p className="hint">The account profile stores your choices. The device tools above also keep a local copy so reading settings apply immediately.</p>
              </div>
            </form>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="Profile status" />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Saved to account</span><Badge tone={profileRow ? "green" : "amber"}>{profileRow ? "Yes" : "Not yet"}</Badge></div>
                <div className="row-between"><span>Last updated</span><span>{profile.updatedAt ? formatDate(profile.updatedAt) : "—"}</span></div>
                <div className="row-between"><span>Reading direction</span><span>{languageByCode(profile.locale).direction === "rtl" ? "Right to left" : "Left to right"}</span></div>
                <div className="row-between"><span>Visibility</span><span>Private to you</span></div>
                <div className="divider" />
                <p style={{ margin: 0 }}>This is not the school&apos;s official accommodation record. Staff create those separately, with a student, support type, dates and optional assessment link.</p>
                <Link className="btn btn-sm" href="/accessibility?tab=accommodations">Open accommodations</Link>
              </div>
            </Card>
            <Card>
              <CardHeader title="Privacy and limits" />
              <div className="card-body small muted stack-sm">
                <p style={{ margin: 0 }}>This profile does not diagnose a condition or label a learner. It records the settings a person chooses.</p>
                <p style={{ margin: 0 }}>Text-to-speech voices come from the device. Speech input is provided by the browser and may use its speech provider.</p>
                <p style={{ margin: 0 }}>Captions and transcripts need a speech-to-text service. That service is not configured in this deployment.</p>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "accommodations" ? (
        <div className="grid grid-wide" id="accommodations">
          <div className="stack">
            <Card>
              <CardHeader
                title={canManage ? "Official accommodations" : "Your official supports"}
                subtitle={canManage
                  ? "Authorized staff only. Records are private and scoped to the student's school. Assessment-linked extra time is used by the quiz runner."
                  : "Only you, your verified family and authorized staff can see these records."}
                action={canManage ? <Link className="btn btn-sm" href="/api/accessibility/accommodations/export">Download CSV</Link> : undefined}
              />
              {canManage ? (
                <div className="card-body">
                  <form action="/accessibility" method="get" className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                    <input type="hidden" name="tab" value="accommodations" />
                    <div style={{ flex: 1, minWidth: 180 }}>
                      <Field label="Search supports" htmlFor="accommodation_search">
                        <input id="accommodation_search" name="q" type="search" defaultValue={accommodationQuery} placeholder="Student, support type or details" />
                      </Field>
                    </div>
                    <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
                    {accommodationQuery ? <Link className="btn btn-sm" href="/accessibility?tab=accommodations">Clear</Link> : null}
                  </form>
                  <p className="hint" style={{ marginBottom: 0 }}>Search only covers the students you are authorized to support in your school.</p>
                </div>
              ) : null}
              {accommodations.length ? (
                <div className="list">
                  {accommodations.map((row) => {
                    const meta = parseJsonObject(row.meta);
                    const type = accommodationType(String(meta.type || "other"));
                    const extra = Number(meta.extra_minutes) || 0;
                    const statusTone = row.status === "active" ? "green" : row.status === "planned" ? "amber" : "default";
                    return (
                      <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name="accessibility" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="row wrap" style={{ gap: 7 }}>
                            <strong className="small">{String(meta.student_name || row.title)}</strong>
                            <Badge tone={statusTone as "green" | "amber" | "default"}>{row.status}</Badge>
                            <Badge tone="blue">{type.label}</Badge>
                            {extra ? <Badge tone="purple">+{extra} min</Badge> : null}
                            {meta.pinned ? <Badge tone="purple">Pinned</Badge> : null}
                            {meta.archived ? <Badge>Archived</Badge> : null}
                            {meta.quiz_title ? <Badge>Assessment: {String(meta.quiz_title)}</Badge> : null}
                          </div>
                          <p className="small" style={{ margin: "5px 0 0", whiteSpace: "pre-wrap" }}>{row.body || "No details recorded."}</p>
                          <div className="tiny muted" style={{ marginTop: 5 }}>
                            {String(meta.start_date || "No start date")}{meta.end_date ? ` to ${String(meta.end_date)}` : ""}
                            {canManage ? ` · ${Number(row.ack_count) || 0} acknowledgement${Number(row.ack_count) === 1 ? "" : "s"}` : ""}
                          </div>
                          {canManage ? (
                            <div className="stack-sm" style={{ marginTop: 8 }}>
                              <form action={updateAccommodationStatus} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                                <input type="hidden" name="accommodation_id" value={row.id} />
                                <label className="tiny muted" htmlFor={`status-${row.id}`}>Status</label>
                                <select id={`status-${row.id}`} name="status" defaultValue={row.status} style={{ maxWidth: 150 }}>
                                  <option value="active">Active</option><option value="planned">Planned</option><option value="ended">Ended</option>
                                </select>
                                <button className="btn btn-sm" type="submit">Update</button>
                              </form>
                              <div className="row wrap" style={{ gap: 6 }}>
                                <form action={organizeAccommodationAction}>
                                  <input type="hidden" name="accommodation_id" value={row.id} />
                                  <input type="hidden" name="organize_action" value={meta.pinned ? "unpin" : "pin"} />
                                  <button className="btn btn-sm" type="submit">{meta.pinned ? "Unpin" : "Pin"}</button>
                                </form>
                                <form action={organizeAccommodationAction}>
                                  <input type="hidden" name="accommodation_id" value={row.id} />
                                  <input type="hidden" name="organize_action" value={meta.archived ? "restore" : "archive"} />
                                  <button className="btn btn-sm" type="submit">{meta.archived ? "Restore" : "Archive"}</button>
                                </form>
                                <form action={notifyAccommodationAction}>
                                  <input type="hidden" name="accommodation_id" value={row.id} />
                                  <button className="btn btn-sm" type="submit">Notify family</button>
                                </form>
                              </div>
                              <form action={shareAccommodationAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                                <input type="hidden" name="accommodation_id" value={row.id} />
                                <label className="tiny muted" htmlFor={`share-${row.id}`}>Share with staff</label>
                                <select id={`share-${row.id}`} name="staff_id" defaultValue="" style={{ maxWidth: 220 }}>
                                  <option value="">Choose staff</option>
                                  {staffMembers.filter((member) => member.id !== user.id).map((member) => (
                                    <option key={member.id} value={member.id}>{member.name}</option>
                                  ))}
                                </select>
                                <button className="btn btn-sm" type="submit">Share</button>
                              </form>
                            </div>
                          ) : row.acknowledged ? (
                            <div className="mt-1"><Badge tone="green"><Icon name="check" size={11} /> Acknowledged</Badge></div>
                          ) : row.status !== "ended" ? (
                            <form action={acknowledgeAccommodation} style={{ marginTop: 8 }}>
                              <input type="hidden" name="accommodation_id" value={row.id} />
                              <input type="hidden" name="return_to" value="accessibility" />
                              <button className="btn btn-sm" type="submit"><Icon name="check" /> I have read this support</button>
                            </form>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="accessibility" title="No official accommodations" message={canManage ? "Create a private support record for a student you are authorized to support." : "Your school has not recorded an official support here. You can still use the device reading tools."} />}
            </Card>
          </div>

          <div className="stack">
            {canManage ? (
              <Card>
                <CardHeader title="Add an accommodation" subtitle="Staff only. The student and verified family can read it; other students cannot." />
                <form action={saveAccommodation}>
                  <div className="card-body stack-sm">
                    <Field label="Student" htmlFor="acc_student" required>
                      <select id="acc_student" name="student_id" required defaultValue="">
                        <option value="" disabled>Choose a student</option>
                        {students.map((student) => <option key={student.id} value={student.id}>{student.name}{student.grade_level ? ` · ${student.grade_level}` : ""}</option>)}
                      </select>
                    </Field>
                    <Field label="Support type" htmlFor="acc_type" required>
                      <select id="acc_type" name="type" required defaultValue="extended_time">
                        {ACCOMMODATION_TYPES.map((type) => <option key={type.key} value={type.key}>{type.label}</option>)}
                      </select>
                    </Field>
                    <Field label="Extra minutes" htmlFor="acc_minutes" hint="Used by assessment timing when an assessment is linked. 0 for non-time supports.">
                      <input id="acc_minutes" name="extra_minutes" type="number" min={0} max={120} defaultValue={0} />
                    </Field>
                    <Field label="Support details" htmlFor="acc_details" required hint="Describe the support, not a diagnosis.">
                      <textarea id="acc_details" name="details" rows={3} maxLength={2000} required placeholder="What should staff provide, and when?" />
                    </Field>
                    <div className="form-grid">
                      <Field label="Start date" htmlFor="acc_start"><input id="acc_start" name="start_date" type="date" defaultValue={new Date().toISOString().slice(0, 10)} /></Field>
                      <Field label="End date" htmlFor="acc_end"><input id="acc_end" name="end_date" type="date" /></Field>
                    </div>
                    <div className="form-grid">
                      <Field label="Status" htmlFor="acc_status">
                        <select id="acc_status" name="status" defaultValue="active"><option value="active">Active</option><option value="planned">Planned</option><option value="ended">Ended</option></select>
                      </Field>
                      <Field label="Assessment (optional)" htmlFor="acc_quiz" hint="Links extra time to a quiz.">
                        <select id="acc_quiz" name="quiz_id" defaultValue=""><option value="">No assessment link</option>{quizzes.map((quiz) => <option key={quiz.id} value={quiz.id}>{quiz.title}{quiz.class_name ? ` · ${quiz.class_name}` : ""}</option>)}</select>
                      </Field>
                    </div>
                    <button className="btn btn-primary" type="submit"><Icon name="plus" /> Save accommodation</button>
                  </div>
                </form>
              </Card>
            ) : (
              <Card>
                <CardHeader title="How supports are decided" />
                <div className="card-body small muted stack-sm">
                  <p style={{ margin: 0 }}>Your school team records official supports. A student or verified family member can acknowledge a support after reading it.</p>
                  <p style={{ margin: 0 }}>Personal reading tools are always available and do not require an official accommodation.</p>
                  <Link className="btn btn-sm" href="/accessibility">Open reading tools</Link>
                </div>
              </Card>
            )}
            <Card>
              <CardHeader title="Accommodation privacy" />
              <div className="card-body small muted stack-sm">
                <p style={{ margin: 0 }}>Only authorized staff, the student, and verified family can read a support record. Other students cannot list or search it.</p>
                <p style={{ margin: 0 }}>Teachers see students in classes they teach or co-teach. Administrators and counselors can review the school scope.</p>
                <p style={{ margin: 0 }}>Every create and status change writes an audit entry.</p>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "library" ? (
        <div className="stack">
          <div className="row wrap" style={{ gap: 6 }}>
            {LIBRARY_TOPICS.map((entry) => (
              <Link
                key={entry.key}
                className={`btn btn-sm${entry.key === libraryTopic.key ? " btn-primary" : ""}`}
                href={`/accessibility?tab=library&topic=${entry.key}`}
              >
                {entry.short}
              </Link>
            ))}
          </div>
          <SupportLibrary
            user={user}
            topic={libraryTopic}
            rows={libraryRows}
            q={libraryQuery}
            selectedId={selectedRecord}
            auditRows={libraryAudit}
            staff={staffMembers}
            classes={libraryClasses}
            quizzes={libraryQuizzes}
            canAuthor={canAuthorLibrary}
            canReview={canReviewLibrary}
          />
        </div>
      ) : null}

      {tab === "language" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Language preference" subtitle="Record the language you prefer for reading, family communication and support conversations." />
            <form action={saveLanguagePreference}>
              <div className="card-body stack-sm">
                <div className="form-grid">
                  <Field label="Preferred language" htmlFor="lang_locale">
                    <select id="lang_locale" name="locale" defaultValue={language.locale}>{ACCESSIBILITY_LANGUAGES.map((entry) => <option key={entry.code} value={entry.code}>{entry.label}</option>)}</select>
                  </Field>
                  <Field label="Reading language" htmlFor="lang_reading">
                    <select id="lang_reading" name="reading_language" defaultValue={language.readingLanguage}>{ACCESSIBILITY_LANGUAGES.map((entry) => <option key={entry.code} value={entry.code}>{entry.label}</option>)}</select>
                  </Field>
                </div>
                <div className="stack-sm">
                  <label className="check"><input type="checkbox" name="translation_support" defaultChecked={language.translationSupport} /> I want translation support for school communication</label>
                  <label className="check"><input type="checkbox" name="captions_requested" defaultChecked={language.captionsRequested} /> I prefer captions or transcripts</label>
                  <label className="check"><input type="checkbox" name="plain_language" defaultChecked={language.plainLanguage} /> I prefer plain-language summaries</label>
                </div>
                <Field label="Notes" htmlFor="lang_notes"><textarea id="lang_notes" name="notes" rows={3} maxLength={1000} defaultValue={language.notes} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="save" /> Save language preference</button>
                <div className="alert alert-info small" style={{ marginBottom: 0 }}>
                  <Icon name="info" />
                  <div>The preference is stored and sets the document language when you apply your profile. The Translate app provides text translation. Full interface localisation and automatic captions are not available in this build.</div>
                </div>
                <Link className="btn btn-sm" href="/translate">Open Translate</Link>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="Reading plan" subtitle="A personal plan, not an assignment. Staff cannot see it unless you share it separately." />
            <form action={saveReadingPlan}>
              <div className="card-body stack-sm">
                <div className="form-grid">
                  <Field label="Minutes per day" htmlFor="read_minutes"><input id="read_minutes" name="daily_minutes" type="number" min={5} max={120} defaultValue={reading.dailyMinutes} /></Field>
                  <Field label="Format" htmlFor="read_format">
                    <select id="read_format" name="format" defaultValue={reading.format}>
                      <option value="mixed">Mixed</option><option value="text">Text</option><option value="audio">Audio</option><option value="print">Print</option>
                    </select>
                  </Field>
                </div>
                <Field label="Goal" htmlFor="read_goal"><input id="read_goal" name="goal" maxLength={300} defaultValue={reading.goal} /></Field>
                <Field label="Notes" htmlFor="read_notes"><textarea id="read_notes" name="notes" rows={3} maxLength={1000} defaultValue={reading.notes} /></Field>
                <label className="check"><input type="checkbox" name="active" defaultChecked={reading.active} /> Keep this plan active</label>
                <button className="btn btn-primary" type="submit"><Icon name="save" /> Save reading plan</button>
                <p className="hint">Use the reading view in Learning supports for text-to-speech, spacing and voice practice.</p>
                <Link className="btn btn-sm" href="/special-learning">Open reading practice</Link>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "focus" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Focus timer" subtitle="Use your saved focus and break lengths. The timer is local to this browser." />
              <div className="card-body"><FocusTimer focusMinutes={focus.focusMinutes} breakMinutes={focus.breakMinutes} /></div>
            </Card>
            <Card>
              <CardHeader title="Focus settings" subtitle="Saved to your account. They do not silence emergency or mandatory school alerts." />
              <form action={saveFocusSetting}>
                <div className="card-body stack-sm">
                  <div className="form-grid">
                    <Field label="Focus minutes" htmlFor="focus_minutes"><input id="focus_minutes" name="focus_minutes" type="number" min={10} max={90} defaultValue={focus.focusMinutes} /></Field>
                    <Field label="Break minutes" htmlFor="break_minutes"><input id="break_minutes" name="break_minutes" type="number" min={1} max={30} defaultValue={focus.breakMinutes} /></Field>
                  </div>
                  <div className="stack-sm">
                    <label className="check"><input type="checkbox" name="quiet_notifications" defaultChecked={focus.quietNotifications} /> Mute non-urgent notification sounds while focusing</label>
                    <label className="check"><input type="checkbox" name="hide_sidebar" defaultChecked={focus.hideSidebar} /> Prefer a quieter layout with less navigation</label>
                  </div>
                  <Field label="Notes" htmlFor="focus_notes"><textarea id="focus_notes" name="notes" rows={3} maxLength={1000} defaultValue={focus.notes} placeholder="What helps you start and finish a task?" /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save focus settings</button>
                  <p className="hint">The saved preference is available to your profile. The timer and navigation preference are applied where the interface supports them.</p>
                </div>
              </form>
            </Card>
          </div>
          <div className="stack">
            <Card>
              <CardHeader title="Screen-reader checklist" subtitle="What to verify with your own assistive technology." />
              <TableWrap>
                <table className="data">
                  <caption className="sr-only">Screen-reader and keyboard checklist</caption>
                  <thead><tr><th scope="col">Check</th><th scope="col">Status</th></tr></thead>
                  <tbody>
                    <tr><td>Skip link reaches main content</td><td><Badge tone="green">Built in</Badge></td></tr>
                    <tr><td>One main landmark and labelled navigation</td><td><Badge tone="green">Built in</Badge></td></tr>
                    <tr><td>Form controls have labels</td><td><Badge tone="green">Checked by audit</Badge></td></tr>
                    <tr><td>Keyboard focus stays visible</td><td><Badge tone="green">Built in</Badge></td></tr>
                    <tr><td>Images have alternatives</td><td><Badge tone="green">Checked by audit</Badge></td></tr>
                    <tr><td>Captions or transcripts</td><td><Badge tone="red">Provider needed</Badge></td></tr>
                    <tr><td>Screen-reader announcement order</td><td><Badge tone="amber">Manual test</Badge></td></tr>
                  </tbody>
                </table>
              </TableWrap>
              <div className="card-body"><Link className="btn btn-sm" href="/accessibility">Run the page audit</Link></div>
            </Card>
            <Card>
              <CardHeader title="Accessibility audit history" subtitle="Staff see school entries. Students see their own preference changes." />
              {isStaff(user) ? (
                auditRows.length ? (
                  <div className="list">
                    {auditRows.map((entry) => (
                      <div key={entry.id} className="list-item">
                        <div className="list-icon"><Icon name="activity" /></div>
                        <div style={{ minWidth: 0 }}><div className="title tiny">{entry.action}</div><div className="sub">{entry.actor_name || "System"} · {formatDate(entry.created_at)}</div></div>
                      </div>
                    ))}
                  </div>
                ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No accessibility audit entries yet.</p></div>
              ) : (
                <div className="card-body small muted">Your preference changes are stored privately. Staff audit views are limited to authorized school roles.</div>
              )}
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}
