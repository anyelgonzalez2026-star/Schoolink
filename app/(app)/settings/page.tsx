import Link from "next/link";
import { requireUser, ROLE_LABELS, sessionReference, isVerifiedMember, MEMBERSHIP_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { googleProviderEnabled } from "@/lib/supabase-auth";
import { updateProfileAction, updateAppearanceAction, changePasswordAction, revokeSessionAction, revokeOtherSessionsAction } from "@/app/actions/settings";
import { saveLocalizationAction } from "@/app/actions/localization";
import {
  CALENDAR_SYSTEMS, DATE_FORMATS, GRADE_SCALES, LOCALIZATION_LOCALES, NUMBER_FORMATS, TIME_ZONE_OPTIONS,
  dateOrderLabel, formatLocalizedDate, formatLocalizedDateTime, formatLocalizedNumber, localeLabel,
  localizationFromMeta, supportedTimeZones, timeZoneLabel,
} from "@/lib/localization";
import { signOutAction } from "@/app/actions/auth";
import { Alert, Avatar, Badge, Card, CardHeader, Field, PageHeader, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";

export const metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string; tab?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const tab = params.tab || "profile";
  const verifiedMember = isVerifiedMember(user);
  const membershipLabel = MEMBERSHIP_LABELS[user.membership_status || "unverified"] || "No school yet";
  const membershipTone = verifiedMember ? "green" : user.membership_status === "pending" ? "amber" : user.membership_status === "rejected" ? "red" : "default";
  const sessionRows = await all<{ token: string; created_at: string; expires_at: string; user_agent: string | null }>(
    "SELECT token, created_at, expires_at, user_agent FROM sessions WHERE user_id = ? ORDER BY created_at DESC", user.id
  );
  const sessions = sessionRows.map(({ token, ...session }) => ({ ...session, ref: sessionReference(token) }));
  const authHistory = await all<{ action: string; meta: string | null; created_at: string }>(
    `SELECT action, meta, created_at FROM audit_logs
     WHERE (actor_id = ? OR target = ?)
       AND action IN ('account.signin','account.create','account.password.change','session.revoke','user.password.reset')
     ORDER BY created_at DESC LIMIT 20`,
    user.id, user.id
  );
  const oauthEnabled = await googleProviderEnabled();
  const prefs = await one<Record<string, unknown>>("SELECT * FROM notification_prefs WHERE user_id = ?", user.id);
  const localizationRow = await one<{ id: string; meta: string | null; updated_at: string }>(
    "SELECT id, meta, updated_at FROM records WHERE app = 'localization_pref' AND owner_id = ? AND school_id IS NOT DISTINCT FROM ? ORDER BY updated_at DESC LIMIT 1",
    user.id, user.school_id
  );
  const localization = localizationFromMeta(localizationRow?.meta, user.locale, user.school_timezone || "America/New_York");
  const timeZoneOptions = Array.from(new Set([localization.timeZone, ...TIME_ZONE_OPTIONS, ...supportedTimeZones()]));
  const linked = user.role === "parent"
    ? await all<{ name: string; status: string }>("SELECT u.name, pl.status FROM parent_links pl JOIN users u ON u.id = pl.student_id WHERE pl.parent_id = ?", user.id)
    : [];
  return (
    <div className="fade-in">
      <PageHeader eyebrow="Account" title="Settings" subtitle="Your profile, accessibility, security, and data controls." />
      {params.saved ? <div className="mb-2"><Alert tone="success">Changes saved.</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <Tabs wrap items={[
        { href: "/settings", label: "Profile", active: tab === "profile" },
        { href: "/settings?tab=appearance", label: "Accessibility", active: tab === "appearance" },
        { href: "/settings?tab=language", label: "Language & region", active: tab === "language" },
        { href: "/settings?tab=security", label: "Security", active: tab === "security" },
        { href: "/settings?tab=data", label: "Data & privacy", active: tab === "data" },
      ]} />

      {tab === "profile" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Your profile" subtitle="This information is shown to people who already share an authorized school space with you." />
            <form action={updateProfileAction}>
              <div className="card-body">
                <div className="row" style={{ gap: 14, marginBottom: 18 }}>
                  <Avatar name={user.name} color={user.avatar_color} size="xl" />
                  <div>
                    <strong style={{ fontSize: 17 }}>{user.name}</strong>
                    <div className="small muted">{user.email}</div>
                    <div className="pill-row" style={{ marginTop: 6 }}><Badge tone="blue">{ROLE_LABELS[user.role]}</Badge><Badge tone={membershipTone}>{membershipLabel}</Badge></div>
                  </div>
                </div>
                <div className="form-grid">
                  <Field label="Full name" htmlFor="name" required><input id="name" name="name" defaultValue={user.name} required /></Field>
                  <Field label="Email address" htmlFor="email"><input id="email" defaultValue={user.email} disabled /></Field>
                </div>
                <div className="form-grid">
                  <Field label="Phone" htmlFor="phone" hint="Only for authorized school communications."><input id="phone" name="phone" defaultValue={user.phone || ""} /></Field>
                  <Field label="Interface language" htmlFor="locale">
                    <select id="locale" name="locale" defaultValue={user.locale}>
                      <option value="en">English</option><option value="es">Español</option><option value="fr">Français</option><option value="de">Deutsch</option><option value="pt">Português</option>
                    </select>
                  </Field>
                </div>
                {user.role === "student" ? <Field label="Grade level" htmlFor="grade_level"><input id="grade_level" name="grade_level" defaultValue={user.grade_level || ""} /></Field> : null}
                {["teacher", "assistant", "substitute"].includes(user.role) ? (
                  <div className="form-grid">
                    <Field label="Subjects taught" htmlFor="subjects"><input id="subjects" name="subjects" defaultValue={user.subjects || ""} /></Field>
                    <Field label="Grades taught" htmlFor="grades_taught"><input id="grades_taught" name="grades_taught" defaultValue={user.grades_taught || ""} /></Field>
                  </div>
                ) : null}
                <Field label="About" htmlFor="bio"><textarea id="bio" name="bio" defaultValue={""} rows={3} placeholder="A short note for your school community" /></Field>
                <button className="btn btn-primary" type="submit">Save profile</button>
              </div>
            </form>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="School membership" />
              <div className="card-body stack-sm">
                <div className="row-between small"><span>School</span><strong>{user.school_name || (user.role === "district_admin" && verifiedMember ? user.district_name : "Personal account")}</strong></div>
                <div className="row-between small"><span>Role</span><strong>{ROLE_LABELS[user.role]}</strong></div>
                <div className="row-between small"><span>School membership</span><Badge tone={membershipTone}>{membershipLabel}</Badge></div>
                {user.requested_school_name ? <div className="row-between small"><span>Requested school</span><span>{user.requested_school_name}</span></div> : null}
                <div className="row-between small"><span>Account</span><Badge tone="green">Active</Badge></div>
                <div className="row-between small"><span>Time zone</span><span>{user.school_timezone || "America/New_York"}</span></div>
                {user.subjects ? <div className="row-between small"><span>Subjects</span><span>{user.subjects}</span></div> : null}
                {user.grade_level ? <div className="row-between small"><span>Grade</span><span>{user.grade_level}</span></div> : null}
                {!verifiedMember ? <Link href="/onboarding" className="btn btn-sm"><Icon name="school" /> {user.membership_status === "pending" ? "View membership status" : "Find your school"}</Link> : null}
                <div className="tiny muted" style={{ marginTop: 4 }}>School membership and family links are verified by your school, not by a sign-in provider.</div>
              </div>
            </Card>
            {user.role === "parent" ? (
              <Card>
                <CardHeader title="Family links" />
                <div className="card-body stack-sm">
                  {linked.length ? linked.map((l) => <div key={l.name} className="row-between small"><span>{l.name}</span><Badge tone={l.status === "verified" ? "green" : "amber"}>{l.status}</Badge></div>) : <p className="small muted">No children linked yet. Your school verifies this link.</p>}
                </div>
              </Card>
            ) : null}
            <Card>
              <CardHeader title="Notifications" action={<Link href="/notifications?tab=preferences" className="btn btn-sm">Open</Link>} />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Browser alerts</span><Badge tone={prefs?.browser ? "green" : "default"}>{prefs?.browser ? "On" : "Off"}</Badge></div>
                <div className="row-between"><span>Summary</span><span style={{ textTransform: "capitalize" }}>{String(prefs?.digest || "daily")}</span></div>
                <div className="row-between"><span>Quiet hours</span><span>{String(prefs?.quiet_start || "21:00")} – {String(prefs?.quiet_end || "07:00")}</span></div>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "appearance" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Accessibility and appearance" subtitle="These choices apply to your account on every device." />
            <form action={updateAppearanceAction}>
              <div className="card-body">
                <div className="field">
                  <label>Theme</label>
                  <div className="row">
                    <label className="option" style={{ flex: 1 }}><input type="radio" name="theme" value="light" defaultChecked={user.theme !== "dark"} /> <span><strong>Light</strong><span className="tiny muted" style={{ display: "block" }}>Bright school workspace</span></span></label>
                    <label className="option" style={{ flex: 1 }}><input type="radio" name="theme" value="dark" defaultChecked={user.theme === "dark"} /> <span><strong>Dark</strong><span className="tiny muted" style={{ display: "block" }}>Lower light at night</span></span></label>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="text_size">Text size: <span id="size-label">{user.text_size}%</span></label>
                  <input id="text_size" name="text_size" type="range" min="90" max="140" step="5" defaultValue={user.text_size} style={{ width: "100%" }} />
                  <div className="hint">Use browser zoom for larger sizes. Text size also adjusts the whole interface.</div>
                </div>
                <label className="check"><input type="checkbox" name="reduced_motion" defaultChecked={!!user.reduced_motion} /> Reduce motion and animation</label>
                <div className="alert alert-info" style={{ marginTop: 14 }}>
                  Keyboard access, visible focus, screen-reader labels, captions, text-to-speech, and translation are built into the apps. Open <Link href="/accessibility">Accessibility</Link> for the full toolkit.
                </div>
                <button className="btn btn-primary" type="submit" style={{ marginTop: 14 }}>Save appearance</button>
              </div>
            </form>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="Reading and language" />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Interface language</span><span>{localeLabel(localization.locale)}</span></div>
                <div className="row-between"><span>Date format</span><span>{formatLocalizedDate(new Date(), localization)}</span></div>
                <div className="row-between"><span>Time zone</span><span>{timeZoneLabel(localization.timeZone)}</span></div>
                <div className="row-between"><span>Screen reader hints</span><Badge tone="green">On</Badge></div>
                <Link href="/settings?tab=language" className="btn btn-sm">Language and region</Link>
                <Link href="/translate" className="btn btn-sm">Open Translate</Link>
                <Link href="/accessibility" className="btn btn-sm">Open Accessibility</Link>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "language" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Language and region" subtitle="Set how dates, numbers, calendars and grades appear in your account." />
            <form action={saveLocalizationAction}>
              <div className="card-body">
                <div className="form-grid">
                  <Field label="Interface language" htmlFor="loc-locale">
                    <select id="loc-locale" name="locale" defaultValue={localization.locale}>
                      {LOCALIZATION_LOCALES.map((code) => <option key={code} value={code}>{localeLabel(code)} ({code})</option>)}
                    </select>
                  </Field>
                  <Field label="Time zone" htmlFor="loc-timezone" hint="Used for dates, times and reminders.">
                    <select id="loc-timezone" name="time_zone" defaultValue={localization.timeZone}>
                      {timeZoneOptions.map((zone) => <option key={zone} value={zone}>{timeZoneLabel(zone)}</option>)}
                    </select>
                  </Field>
                </div>
                <div className="form-grid">
                  <Field label="Date order" htmlFor="loc-date">
                    <select id="loc-date" name="date_format" defaultValue={localization.dateFormat}>
                      {DATE_FORMATS.map((format) => <option key={format} value={format}>{format === "MDY" ? "Month / day / year" : format === "DMY" ? "Day / month / year" : "Year / month / day"}</option>)}
                    </select>
                  </Field>
                  <Field label="Number format" htmlFor="loc-number">
                    <select id="loc-number" name="number_format" defaultValue={localization.numberFormat}>
                      {NUMBER_FORMATS.map((format) => <option key={format} value={format}>{format === "us" ? "1,234.56" : format === "eu" ? "1.234,56" : "1 234,56"}</option>)}
                    </select>
                  </Field>
                </div>
                <div className="form-grid">
                  <Field label="Calendar system" htmlFor="loc-calendar">
                    <select id="loc-calendar" name="calendar_system" defaultValue={localization.calendarSystem}>
                      {CALENDAR_SYSTEMS.map((system) => <option key={system} value={system}>{system === "gregorian" ? "Gregorian" : system === "buddhist" ? "Buddhist" : system === "islamic" ? "Islamic" : system === "hebrew" ? "Hebrew" : "Japanese"}</option>)}
                    </select>
                  </Field>
                  <Field label="First day of week" htmlFor="loc-first-day">
                    <select id="loc-first-day" name="first_day_of_week" defaultValue={String(localization.firstDayOfWeek)}>
                      <option value="0">Sunday</option><option value="1">Monday</option>
                    </select>
                  </Field>
                </div>
                <Field label="Grade scale" htmlFor="loc-grade" hint="Used when grades are shown to you.">
                  <select id="loc-grade" name="grade_scale" defaultValue={localization.gradeScale}>
                    {GRADE_SCALES.map((scale) => <option key={scale} value={scale}>{scale === "A-F" ? "A–F letters" : scale === "percentage" ? "Percentage" : scale === "1-4" ? "1–4 scale" : "IB 1–7"}</option>)}
                  </select>
                </Field>
                <div className="form-actions"><button className="btn btn-primary" type="submit"><Icon name="save" /> Save language and region</button></div>
              </div>
            </form>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="Saved preferences" subtitle="This preview uses your server-side settings." />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Language</span><strong>{localeLabel(localization.locale)}</strong></div>
                <div className="row-between"><span>Time zone</span><strong>{timeZoneLabel(localization.timeZone)}</strong></div>
                <div className="row-between"><span>Date order</span><strong>{dateOrderLabel(localization)}</strong></div>
                <div className="row-between"><span>Calendar</span><strong>{localization.calendarSystem}</strong></div>
                <div className="row-between"><span>First day</span><strong>{localization.firstDayOfWeek === 1 ? "Monday" : "Sunday"}</strong></div>
                <div className="row-between"><span>Grade scale</span><strong>{localization.gradeScale}</strong></div>
                <div className="divider" />
                <div className="row-between"><span>Date example</span><span>{formatLocalizedDate(new Date(), localization)}</span></div>
                <div className="row-between"><span>Date and time</span><span>{formatLocalizedDateTime(new Date(), localization)}</span></div>
                <div className="row-between"><span>Number example</span><span>{formatLocalizedNumber(1234.56, localization)}</span></div>
                {localizationRow?.updated_at ? <div className="tiny muted">Saved {formatDateTime(localizationRow.updated_at)}</div> : <div className="tiny muted">Defaults come from your school time zone until you save.</div>}
              </div>
            </Card>
            <Card>
              <CardHeader title="About these settings" />
              <div className="card-body small muted stack-sm">
                <p>These choices apply to your account. School-wide time and grading defaults stay under administrator control.</p>
                <p>Changing the calendar system changes display and labels only. Stored dates and deadlines do not move.</p>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "security" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Change password" subtitle="Changing your password signs out your other sessions." />
            <form action={changePasswordAction}>
              <div className="card-body">
                <Field label="Current password" htmlFor="current" required><input id="current" name="current" type="password" required autoComplete="current-password" /></Field>
                <div className="form-grid">
                  <Field label="New password" htmlFor="next" hint="At least 8 characters." required><input id="next" name="next" type="password" minLength={8} required autoComplete="new-password" /></Field>
                  <Field label="Confirm new password" htmlFor="confirm" required><input id="confirm" name="confirm" type="password" minLength={8} required autoComplete="new-password" /></Field>
                </div>
                <button className="btn btn-primary" type="submit">Change password</button>
              </div>
            </form>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="Active sessions" action={<form action={revokeOtherSessionsAction}><button className="btn btn-sm" type="submit">Sign out others</button></form>} />
              <div className="list">
                {sessions.map((s) => (
                  <div key={s.ref} className="list-item" style={{ alignItems: "center" }}>
                    <div className="list-icon"><Icon name="shield" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{s.user_agent ? s.user_agent.slice(0, 48) : "Current device"}</div>
                      <div className="sub">Started {formatDate(s.created_at)} · expires {formatDate(s.expires_at)}</div>
                    </div>
                    <form action={revokeSessionAction}><input type="hidden" name="ref" value={s.ref} /><button className="btn btn-sm" type="submit">Revoke</button></form>
                  </div>
                ))}
              </div>
            </Card>
            <Card>
              <CardHeader title="Authentication history" subtitle="Recent sign-in and account security events." />
              <div className="list">
                {authHistory.length ? authHistory.map((event, index) => {
                  let meta: { method?: string; provider?: string } = {};
                  try { meta = JSON.parse(event.meta || "{}"); } catch {}
                  const method = meta.method || meta.provider || "password";
                  const label = event.action === "account.signin"
                    ? method === "google" ? "Google sign-in" : "Password sign-in"
                    : event.action === "account.create" ? "Account created"
                    : event.action === "account.password.change" ? "Password changed"
                    : event.action === "user.password.reset" ? "Password reset by school administrator"
                    : "Session signed out";
                  return (
                    <div key={`${event.created_at}-${index}`} className="list-item" style={{ alignItems: "center" }}>
                      <div className="list-icon"><Icon name="clock" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title">{label}</div>
                        <div className="sub">{formatDateTime(event.created_at)}</div>
                      </div>
                      <Badge tone={event.action === "account.signin" ? "green" : "default"}>{method === "google" ? "Google" : "Password"}</Badge>
                    </div>
                  );
                }) : <div className="card-body small muted">No authentication events recorded yet.</div>}
              </div>
            </Card>
            <Card>
              <CardHeader title="Account security" />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Password sign-in</span><Badge tone="green">Enabled</Badge></div>
                <div className="row-between"><span>Google sign-in</span><Badge tone={oauthEnabled ? "green" : "default"}>{oauthEnabled ? "Enabled" : "Not configured"}</Badge></div>
                <div className="row-between"><span>Two-step verification</span><Badge>Not enabled</Badge></div>
                <Link className="btn btn-sm" href="/settings/security"><Icon name="shield" /> Security and privacy center</Link>
                <p className="tiny muted">Google sign-in still requires the same school membership check. It never grants a role by itself.</p>
                <form action={signOutAction}><button className="btn btn-sm" type="submit"><Icon name="logout" /> Sign out</button></form>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "data" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Data and privacy" subtitle="Your school controls student records. You can inspect and export your own account data." />
            <div className="card-body stack">
              <div className="row-between"><div><strong className="small">Export your account data</strong><div className="tiny muted">Download a JSON copy of your profile, classes, submissions, notifications, and files metadata.</div></div><a className="btn btn-sm" href="/api/export"><Icon name="download" /> Export</a></div>
              <div className="divider" />
              <div className="row-between"><div><strong className="small">School retention policy</strong><div className="tiny muted">Records are retained per school policy. Your school administrator manages retention and deletion.</div></div><Badge tone="blue">School-managed</Badge></div>
              <div className="divider" />
              <div className="row-between"><div><strong className="small">Privacy requests</strong><div className="tiny muted">Ask your school to export, correct, delete or explain your records.</div></div><Link className="btn btn-sm" href="/settings/security?tab=privacy">Privacy center</Link></div>
              <div className="divider" />
              <div className="row-between"><div><strong className="small">Agent memory</strong><div className="tiny muted">Inspect and delete what agents remember about you.</div></div><Link className="btn btn-sm" href="/agents?tab=memory">Open memory</Link></div>
            </div>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="Your data" />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Account created</span><span>{formatDate(user.created_at || new Date().toISOString())}</span></div>
                <div className="row-between"><span>School</span><span>{user.school_name || (verifiedMember && user.role === "district_admin" ? user.district_name : "No school connected")}</span></div>
                <div className="row-between"><span>Role</span><span>{ROLE_LABELS[user.role]}</span></div>
                <div className="row-between"><span>Session records</span><span>{sessions.length}</span></div>
              </div>
            </Card>
            <Card><div className="card-body"><div className="credit"><Icon name="sparkles" size={12} /> Schoolink V1 · Made By Anyel Gonzalez</div></div></Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}
