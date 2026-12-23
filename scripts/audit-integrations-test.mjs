/**
 * Audit history and integration consent audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/audit-integrations-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const suffix = Math.random().toString(36).slice(2, 9);
const marker = `Audit Consent Audit ${suffix}`;
const tokens = {
  admin: `ac-admin-${suffix}`,
  teacher: `ac-teacher-${suffix}`,
  other: `ac-other-${suffix}`,
  district: `ac-district-${suffix}`,
};
const headers = (role, extra = {}) => ({ Cookie: `schoolink_session=${tokens[role]}`, ...extra });

function parseForms(html) {
  const out = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] || "";
      if (name) inputs[name] = value;
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name && !(name in inputs)) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], mustContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => ""), location: res.headers.get("location") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

const started = new Date().toISOString();
const auditIds = [];
let integrationBackup = null;
let integrationId = "";
try {
  const fixtures = {
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield' AND status = 'active'"),
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield' AND status = 'active'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher2' AND school_id = 's-rivergate' AND status = 'active'"),
    district: await one("SELECT id FROM users WHERE id = 'u-district' AND role = 'district_admin'"),
  };
  if (!fixtures.admin || !fixtures.teacher || !fixtures.other || !fixtures.district) throw new Error("Audit fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["admin", "u-admin"], ["teacher", "u-teacher"], ["other", "u-teacher2"], ["district", "u-district"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }

  const primaryId = `log_audit_${suffix}_a`;
  const secondaryId = `log_audit_${suffix}_b`;
  const crossId = `log_audit_${suffix}_c`;
  auditIds.push(primaryId, secondaryId, crossId);
  await pool.query(
    `INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at)
     VALUES ($1,'s-northfield','u-admin',$2,$3,$4,now()), ($5,'s-northfield','u-teacher',$6,$7,$8,now()),
            ($9,'s-rivergate','u-teacher2',$10,$11,$12,now())`,
    [
      primaryId, `audit.test.${suffix}`, `target-${suffix}`, JSON.stringify({ marker, note: "primary detail" }),
      secondaryId, `audit.other.${suffix}`, `target-${suffix}`, JSON.stringify({ marker, note: "secondary detail" }),
      crossId, `audit.cross.${suffix}`, `cross-${suffix}`, JSON.stringify({ marker, note: "cross school" }),
    ]
  );

  const list = await get(`/admin/audit?q=${encodeURIComponent(suffix)}`, "admin");
  check("administrator opens audit history", list.status === 200 && list.text.includes(`audit.test.${suffix}`), String(list.status));
  check("audit search shows the school entry and hides another school", list.text.includes(`target-${suffix}`) && !list.text.includes(`cross-${suffix}`));
  const filtered = await get(`/admin/audit?action=${encodeURIComponent(`audit.test.${suffix}`)}`, "admin");
  check("action filter narrows the audit list", filtered.status === 200 && filtered.text.includes(`audit.test.${suffix}`) && !filtered.text.includes(`audit.other.${suffix}`), String(filtered.status));
  const actorFiltered = await get(`/admin/audit?actor=${encodeURIComponent("u-teacher")}`, "admin");
  check("actor filter finds the teacher entry", actorFiltered.status === 200 && actorFiltered.text.includes(`audit.other.${suffix}`));

  const detail = await get(`/admin/audit/${primaryId}`, "admin");
  check("audit detail renders the structured entry", detail.status === 200 && detail.text.includes(`audit.test.${suffix}`) && detail.text.includes("primary detail"), String(detail.status));
  check("audit detail shows the related target entry", detail.text.includes(`audit.other.${suffix}`));
  const teacherList = await get("/admin/audit", "teacher");
  check("teacher cannot open audit history", [302, 303, 307].includes(teacherList.status), String(teacherList.status));
  const signedOutList = await get("/admin/audit");
  check("signed-out audit history redirects to sign in", [302, 303, 307].includes(signedOutList.status), String(signedOutList.status));
  const teacherDetail = await get(`/admin/audit/${primaryId}`, "teacher");
  check("teacher cannot open the audit detail", [302, 303, 307].includes(teacherDetail.status) && !teacherDetail.text.includes("primary detail"), String(teacherDetail.status));
  const districtDetail = await get(`/admin/audit/${primaryId}`, "district");
  check("district administrator cannot open a school audit entry", [302, 303, 307].includes(districtDetail.status), String(districtDetail.status));

  const csv = await get(`/api/audit/export?q=${encodeURIComponent(suffix)}`, "admin");
  check("audit CSV exports the filtered school rows", csv.status === 200 && csv.text.includes(`audit.test.${suffix}`) && csv.text.includes(`target-${suffix}`), String(csv.status));
  check("audit CSV excludes another school and is private", !csv.text.includes(`cross-${suffix}`) && (csv.headers.get("cache-control") || "").includes("no-store"));
  const teacherCsv = await get(`/api/audit/export?q=${encodeURIComponent(suffix)}`, "teacher");
  check("teacher is denied the audit CSV", teacherCsv.status === 403, String(teacherCsv.status));
  const signedOutCsv = await get(`/api/audit/export?q=${encodeURIComponent(suffix)}`);
  check("signed-out audit CSV is denied", signedOutCsv.status === 401, String(signedOutCsv.status));
  check("audit export writes its own audit entry", !!(await one(
    "SELECT 1 FROM audit_logs WHERE action = 'audit.export' AND actor_id = 'u-admin' AND created_at >= $1",
    started
  )));

  integrationBackup = await one(
    "SELECT * FROM records WHERE app = 'integration' AND school_id = 's-northfield' AND meta::jsonb ->> 'provider' = 'calendar' ORDER BY updated_at DESC LIMIT 1"
  );
  integrationId = integrationBackup?.id || "";
  if (integrationBackup) {
    await pool.query("UPDATE records SET meta = (meta::jsonb || '{\"enabled\":false,\"consent_status\":\"revoked\"}'::jsonb)::text WHERE id = $1", [integrationBackup.id]);
  }
  const detailPage = await get("/integrations/calendar", "admin");
  const consentForm = findForm(detailPage.text, ["provider", "permissions", "notes"], "Grant consent and enable");
  check("integration detail exposes the consent form", detailPage.status === 200 && !!consentForm, String(detailPage.status));
  const granted = await post("/integrations/calendar", "admin", consentForm, {
    provider: "calendar", permissions: "read:calendar", notes: marker, intent: "grant",
  });
  const grantedRow = await one(
    "SELECT id, status, meta FROM records WHERE app = 'integration' AND school_id = 's-northfield' AND meta::jsonb ->> 'provider' = 'calendar' ORDER BY updated_at DESC LIMIT 1"
  );
  integrationId = grantedRow?.id || integrationId;
  const grantedMeta = JSON.parse(grantedRow?.meta || "{}");
  check("grant consent enables the integration and stores permissions", [200, 302, 303, 307].includes(granted.status) && grantedRow?.status === "connected" && grantedMeta.enabled === true && grantedMeta.consent_status === "granted" && grantedMeta.permissions?.includes("read:calendar"), `${granted.status}`);
  check("grant consent stores the administrator and notes", grantedMeta.consent_granted_by === "u-admin" && grantedMeta.notes === marker);
  check("grant consent writes an audit entry", !!(await one(
    "SELECT 1 FROM audit_logs WHERE action = 'integration.consent.grant' AND target = $1 AND actor_id = 'u-admin' AND created_at >= $2",
    integrationId, started
  )));
  const grantedPage = await get("/integrations/calendar", "admin");
  check("integration page renders granted consent history", grantedPage.text.includes("Consent granted") && grantedPage.text.includes(marker));

  const revokeForm = findForm(grantedPage.text, ["provider", "permissions", "notes", "reason"], "Revoke consent");
  const revoked = await post("/integrations/calendar", "admin", revokeForm, {
    provider: "calendar", permissions: "read:calendar", notes: marker, reason: `${marker} reason`, intent: "revoke",
  });
  const revokedRow = await one("SELECT id, status, meta FROM records WHERE id = $1", integrationId);
  const revokedMeta = JSON.parse(revokedRow?.meta || "{}");
  check("revoke consent disables the integration and stores the reason", [200, 302, 303, 307].includes(revoked.status) && revokedRow?.status === "disabled" && revokedMeta.enabled === false && revokedMeta.consent_status === "revoked" && revokedMeta.consent_revocation_reason === `${marker} reason`, `${revoked.status}`);
  check("revoke consent writes an audit entry with the reason", !!(await one(
    "SELECT 1 FROM audit_logs WHERE action = 'integration.consent.revoke' AND target = $1 AND meta LIKE $2 AND created_at >= $3",
    integrationId, `%${marker} reason%`, started
  )));
  const revokedPage = await get("/integrations/calendar", "admin");
  check("integration page renders revoked consent and reason", revokedPage.text.includes("Consent revoked") && revokedPage.text.includes(`${marker} reason`));

  const forgedForm = findForm(revokedPage.text, ["provider", "permissions", "notes"], "Grant consent and enable");
  const forged = await post("/integrations/calendar", "teacher", forgedForm, {
    provider: "calendar", permissions: "read:calendar", notes: "forged", intent: "grant",
  });
  const afterForged = await one("SELECT status, meta FROM records WHERE id = $1", integrationId);
  const afterForgedMeta = JSON.parse(afterForged?.meta || "{}");
  check("teacher cannot grant integration consent", [200, 302, 303, 307, 500].includes(forged.status) && afterForged?.status === "disabled" && afterForgedMeta.enabled === false, String(forged.status));
  const otherPage = await get("/integrations/calendar", "other");
  check("another school cannot read the Northfield consent record", otherPage.status === 200 && !otherPage.text.includes(marker));
} catch (error) {
  failed++;
  console.error("Audit/integration audit crashed:", error);
} finally {
  if (integrationId) {
    if (integrationBackup) {
      await pool.query(
        "UPDATE records SET owner_id=$1, title=$2, subtitle=$3, body=$4, status=$5, visibility=$6, meta=$7, created_at=$8, updated_at=$9 WHERE id=$10",
        [integrationBackup.owner_id, integrationBackup.title, integrationBackup.subtitle, integrationBackup.body, integrationBackup.status, integrationBackup.visibility, integrationBackup.meta, integrationBackup.created_at, integrationBackup.updated_at, integrationId]
      ).catch(() => {});
    } else {
      await pool.query("DELETE FROM records WHERE id = $1", [integrationId]).catch(() => {});
    }
    await pool.query("DELETE FROM audit_logs WHERE target = $1 AND action LIKE 'integration.consent.%'", [integrationId]).catch(() => {});
  }
  if (auditIds.length) await pool.query("DELETE FROM audit_logs WHERE id = ANY($1)", [auditIds]).catch(() => {});
  await pool.query("DELETE FROM audit_logs WHERE action = 'audit.export' AND actor_id = 'u-admin' AND created_at >= $1", [started]).catch(() => {});
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]).catch(() => {});
  await pool.end();
}
console.log(`\nAudit/integration suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
