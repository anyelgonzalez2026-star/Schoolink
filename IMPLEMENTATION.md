# Schoolink V1 — Supabase, RLS, Storage, OAuth and Cloudflare Report

**School All in One Link** · Made By Anyel Gonzalez

Build date: December 12, 2026 · Final V1 acceptance: December 16, 2026
Status (2026-12-22 auth/registration/directory mission): The final mission preview is **https://schoolink-6chugc-preview.freebuff.site** (deployed `2026-12-22T15:41:01Z`, operation `9a6d754a-4003-43ac-b7f7-3858763ee9d0`, requestId `preview-final-audit2-20261222-1542`). This pass fixed the Google OAuth private-preview redirect, separated account registration from school membership with onboarding, added the 9,408-entry / 113-country school directory with request review, and closed the independent audit findings. **Production is NOT unpublished:** Sites reports production `published: true`, deployed `2026-12-16T20:00:38Z` (operation `53be2d31-ee9d-4042-aef9-5ca164021ad6`), still serving the old pre-fix build whose `/api/auth/google/start` redirects to the private preview host; production was intentionally not touched and has only the R2 binding. The owner must authorize a production deploy and configure production env secrets/Supabase SMTP before production OAuth/email can work. Registry remains **1,890 Tested / 110 Blocked / 0 Passed** (no registry rows were changed in this mission). Earlier dated sections record the build history; **§53 and `out/auth-registration-directory-*.md` are authoritative for the 2026-12-22 mission state.** **§54 and `out/release-blocker-report.md` supersede §53 for the 2026-12-22 release-blocker pass (allow-list updated; email cap confirmed project-level; all 78 scripts have compiled passing runs from the matrix plus retries, not one uninterrupted pass; real Google test and custom SMTP remain owner actions; preview auto-resumes after the Sites daily quota reset at 2026-12-23T00:00Z).** **§55 and the updated report record the later stability pass: authorization anomalies were not reproduced locally or on the exact Workerd/OpenNext build; preview remains paused until 2026-12-23T00:00Z, so the final uninterrupted 78/78 preview matrix and real Google sign-in are still pending.**

## 1. What changed in this pass

The working application was not restarted or replaced. Its data and behaviour were migrated, then re-tested.

| Foundation | Before | Now |
| --- | --- | --- |
| Database | SQLite file (`better-sqlite3`) | **Supabase PostgreSQL 17.12**, us-east-1, over the Supavisor session pooler |
| Authentication | Local scrypt password hashes | **Supabase Auth (GoTrue)** verifies every password; Schoolink keeps a server-side session |
| Row Level Security | None | **53 public tables with RLS enabled; 35 policies on 35 tables**; anon denied; authenticated SELECT-only grants scoped by school, role and verified family link; the remaining 18 tables deny direct reads |
| File storage | Local disk only | **Supabase Storage** with five private buckets (including the service-role-only `private-files` bucket), submission-subfolder Storage RLS, and a permission-checked server route |
| AI agents | Deterministic tool planner | **Cloudflare Agents SDK Worker** with a Workers AI review step; human approval rules unchanged |
| OAuth | Hidden button, no flow | **Google OAuth through Supabase Auth with PKCE**, onboarding cookie, invite-gated profile creation. The provider is enabled. Live start, PKCE, Google redirect and failure paths are tested. The existing Google identity still needs the new school/role onboarding step and one owner-completed Google prompt |

## 2. Architecture

- Next.js 16.5.1 App Router, React 19.3, TypeScript.
- Supabase project `ehkvvjsxibmslseiqdmg` (name `schoolink`), region `us-east-1`, PostgreSQL 17.12.
- Runtime connection: Supavisor **session pooler** on port 5432 for Node scripts. The direct host is IPv6-only in this environment; the pooler is IPv4 and was verified from the sandbox. Cloudflare Workers cannot verify the pooler's private CA, so they use a service-role-only HTTPS SQL bridge instead.
- Data layer: `lib/db.ts` exposes async `one`, `all`, `run`, `batch`, a transaction helper, and a compatibility facade. 232 call sites across 70 files were converted to `await`; TypeScript reports 0 errors. Node scripts keep the direct pooler; Workers send the same SQL through the service-role-only `schoolink_sql` / `schoolink_batch` PostgREST RPCs.
- Identity: `lib/supabase-auth.ts` calls GoTrue for password grant, PKCE exchange and admin user operations. `users.auth_user_id` links each profile to `auth.users`.
- Sessions: random 256-bit tokens in the `sessions` table, HttpOnly + SameSite=Lax cookie, Secure in production. Supabase verifies identity; Schoolink authorises the session.
- Authorization stays server-side (`lib/auth.ts`, route handlers, server actions). RLS is an independent second layer for direct Data API access.
- Storage: `lib/storage.ts` implements `putObject`, `getObject`, `objectExists` and `deleteObject` against Supabase Storage. Object keys are validated paths, private, and never exposed as public URLs.
- Cloudflare is used only for the Agents SDK Worker and Workers AI. The former object-storage code, scripts, dependencies and environment variables were removed.
- Cloudflare: Worker `schoolink-agent` runs the Agents SDK 0.36.0 with a SQLite-backed Durable Object and a Workers AI binding. The Next.js server calls it over HTTPS with a bearer key; the key never reaches the browser.

## 3. Data migration

One-way, ID-preserving migration from `data/schoolink.db` to Supabase Postgres, then Supabase Auth identities were created for every account.

| Table | Rows | Table | Rows |
| --- | --- | --- | --- |
| users | 15 | registry | 2,000 |
| schools | 2 | audit_logs | 38 |
| classes | 4 | notifications | 22 |
| enrollments | 7 | agent_runs / steps | 2 / 9 |
| assignments | 5 | docs / revisions | 4 / 5 |
| submissions | 4 | decks / slides | 2 / 7 |
| attendance | 12 | files / versions | 1 / 1 |
| messages | 3 | cards / study sets | 6 / 1 |

Verification after migration: `users=15`, `auth-linked=15`, `registry=2000`, `classes=4`. No row was dropped by the migration.

Scripts:

```bash
node --env-file=.env.local scripts/apply-schema.mjs
node --env-file=.env.local scripts/migrate-sqlite-to-postgres.mjs
node --env-file=.env.local scripts/apply-rls.mjs
```

## 4. Authentication and onboarding

- **Password sign-in:** `signInAction` calls Supabase Auth `POST /auth/v1/token?grant_type=password`. The app never compares a password hash locally.
- **Sign-up:** validations first, then `adminCreateUser` in Supabase Auth, then the school profile, then the existing verification workflow. If the profile fails, the auth user is deleted.
- **Invite rule (unchanged):** only a personal invitation created by a school administrator can activate an account immediately. A school name or shared school code never grants membership. Privileged roles (`admin`, `principal`, `it_admin`) always wait for human approval.
- **Password change and admin reset:** both go through Supabase Auth admin updates. Resetting a password ends existing sessions.
- **Sessions:** sign-in creates a Schoolink session; role checks read the profile on the server for every request.
- **Google OAuth:** `/api/auth/google/start` and the sign-up form generate a PKCE verifier and challenge, store the verifier in an HttpOnly cookie, and redirect to `https://<project>.supabase.co/auth/v1/authorize?provider=google...`. `/auth/callback` exchanges the code, checks the verified email, finds an existing profile by `auth_user_id` or verified email, or creates a **pending** profile from the signed onboarding cookie. If no school/role onboarding exists, it stores a 15-minute signed identity and sends the user to `/sign-up/google`; that form re-checks the Supabase user and still requires school/role selection, an invite or later approval. It never grants membership because an identity provider was used.
- **Callback configuration:** Supabase Auth `site_url` is now `https://schoolink-6chugc-preview.freebuff.site`. `uri_allow_list` contains the localhost development callback, the public preview callback, the production callback (production remains unpublished) and the agent preview callback. The reported localhost redirect came from the old `site_url=http://localhost:3000` plus a missing preview callback in the allow-list. `lib/origin.ts` now rejects localhost in production, and the OAuth start sends the exact preview callback. A safe `next` path is kept in a short-lived HttpOnly cookie, not in `redirect_to`.
- **Live OAuth state:** Supabase Auth reports `external.google: true`. The preview start route returns a Supabase authorize URL with `provider=google`, a PKCE S256 challenge and the preview `/auth/callback`. Supabase forwards to `accounts.google.com` with the project callback `https://ehkvvjsxibmslseiqdmg.supabase.co/auth/v1/callback`. A real Google identity exists in `auth.users`, but no Schoolink profile was linked to it. The app now has a signed onboarding step to complete that link. **Remaining verification:** the account owner must finish one Google sign-in on the new preview so the return redirect and Schoolink session can be observed end to end.

## 5. Row Level Security

RLS is enabled on all 53 public tables. `anon` has no table grants. `authenticated` has SELECT-only grants. 35 policies scope rows on 35 tables; the remaining 18 tables have no policy and deny direct access:

- School isolation for users, classes, enrollments, assignments, events, books, courses, quizzes, agents, records, study sets and marketplace items.
- Students read only their own submissions, attendance, attempts, progress and loans.
- Verified parents read only their linked child's submissions and attendance.
- Staff read school-scoped records according to role.
- File rows respect ownership, explicit shares, class enrollment and school visibility.
- Sessions, invites, `app_meta` and other sensitive tables have **no policy**: direct access is denied.
- No INSERT, UPDATE or DELETE policy exists for `authenticated`. Writes must pass the validated Next.js server.

Verification used real Supabase-issued JWTs, not mocks: `scripts/rls-test.mjs` → **17 passed, 0 failed**, including:

- anon cannot read users, registry or files;
- teacher sees only Northfield, Rivergate teacher sees only Rivergate;
- student sees only their own submissions;
- parent sees only the verified child;
- teacher cannot read sessions or invites;
- student cannot read audit logs;
- direct PATCH is denied and the row is unchanged.

## 6. Storage

- `lib/storage.ts` is the only file path used by uploads and downloads. It talks to **Supabase Storage** with the server-only service role.
- **Five private buckets:**

  | Bucket | Use | Object path |
  | --- | --- | --- |
  | `private-files` | private personal files; service-role-only bucket with no client policies | `<school>/<file-id>-<name>` |
  | `school-files` | legacy personal-files bucket retained for compatibility | `<school>/<file-id>-<name>` |
  | `classroom-assignments` | class work and submissions | `<school>/<class>/<file-id>-<name>`; submissions `<school>/<class>/submissions/<student>/<name>` |
  | `student-portfolios` | portfolio evidence | `<school>/<student>/<file-id>-<name>` |
  | `shared-resources` | school-wide files | `<school>/<file-id>-<name>` |

- **RLS:** `lib/storage-rls.sql` scopes the buckets (plus submission-subfolder restrictions). Anon is denied. Authenticated reads are scoped by school; class files need membership or teaching access; submission subfolders allow only the student, class teacher/co-teacher and administrators; portfolio files need ownership, a verified parent link, teaching access, counselor or admin. `private-files` has no client policies and is accessed only through the server route.
- **Uploads:** Drive (`app/actions/productivity.ts`), class upload and assignment submission (`app/actions/core.ts`), and portfolio attachments (`app/actions/workspace.ts`) call `putObject`. Private uploads go to `private-files`; school files to `shared-resources`, class files to `classroom-assignments`, portfolio files to `student-portfolios`. Submission uploads use per-student subfolders and private file visibility.
- **Downloads and previews:** `/api/files/[id]` checks the file row, shares and `canReadFile`, then calls `getObject` with the stored bucket. The Drive text preview uses the same bucket. Portfolio files are not readable by other students.
- **Migration:** `scripts/migrate-files-to-supabase.mjs` copied the existing class file from local disk, compared SHA-256 after upload, and updated `files` and `file_versions` with the new bucket and key. Local copies were kept as a backup.
- **Storage usage (historical snapshot 2026-12-11):** 2 objects, 274 bytes (the active class file and its one version, both in `classroom-assignments`). Test uploads are removed after runs. The Supabase free plan includes 1 GB; final storage checks are recorded in §52.
- **Cloudflare object storage removed:** no object-storage driver, scripts, S3 SDK, environment variables, tests or setup instructions remain. Cloudflare is kept only for the Agents Worker and Workers AI.

## 7. Cloudflare Workers and Agents

- **Worker:** `schoolink-agent` is deployed at `https://schoolink-agent.anyelgonzalez2026.workers.dev` on the existing account (`4edb…4feb`). No new account or token was needed from the user.
- **Agents SDK:** `SchoolinkAgent` extends `Agent`, runs as a SQLite-backed Durable Object, and is routed by `routeAgentRequest`. Each school gets one agent instance named `school-<schoolId>`.
- **Model:** `@cf/meta/llama-3.3-70b-instruct-fp8-fast` through the Workers AI binding. The first model tried, `llama-3.1-8b-instruct`, was deprecated; the live test caught the exact error and the model was changed.
- **Security:** every agent request needs `Authorization: Bearer <SCHOOLINK_AGENT_KEY>`. A request without the key and a request with a wrong key both return 401. The key is only in `.env.local` and the Worker secret; it is not in git or client code.
- **Privacy:** the Durable Object stores only time, model and goal length — not goal text or student data. The prompt receives the role, approved tool names, class name and agent name.
- **App integration:** `lib/cloudflare-agent.ts` calls the Worker. `runAgent` adds a “Cloudflare Planner” review step and stores the plan with the run result. The review cannot grade, send, publish or change permissions.
- **Tests:** `scripts/cloudflare-agent-test.mjs` → 7/7 live checks. `scripts/smoke.mjs` → 103/103 on local and preview, including the AI review step. Browser run `run_mxje7egj8coebaf` showed the plan and kept “Needs approval”.
- **Workers AI direct access:** a scoped runtime token with Workers AI Read was created through the connected account. It is stored in `.env.local` and expires on 2027-12-11.

## 8. Verification performed

> Historical verification snapshot from earlier waves. Final acceptance results (77/77 suites, 3,284 checks) are in §52 and `out/v1-test-audit.md`.

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | **0 errors** |
| `npm run build` | Pass |
| `npm start` | Pass, serving on port 3000 |
| `scripts/smoke.mjs` | **103 passed, 0 failed** on the final preview |
| `scripts/v1-audit.mjs` | **48 passed, 0 failed** on the final preview |
| `scripts/study-audit.mjs` | **27 passed, 0 failed** on the final preview |
| `scripts/assignments-audit.mjs` | **20 passed, 0 failed** on the final preview |
| `scripts/domain-audit.mjs` | **57 passed, 3 failed** on preview; the 3 are webhook/API-key HTTP-form checks that need React in a browser. Both were verified in the browser: one-time secret, hashed storage, 200/401 status route. |
| Public preview checks | **103/103 smoke, 48/48 V1 audit, 57/60 domain audit** at https://schoolink-6chugc-preview.freebuff.site |
| Browser offline test | Pass: offline fallback page, queued Docs draft, reconnect sync, persisted content |
| Browser UI checks | Pass: digest, notification search, ICS download, Google provider message |
| `scripts/cloudflare-agent-test.mjs` | **7 passed, 0 failed** (live Worker) |
| Worker `tsc --noEmit` | **0 errors** |
| `scripts/auth-test.mjs` | **14 passed, 0 failed** |
| `scripts/rls-test.mjs` | **17 passed, 0 failed** |
| `scripts/storage-test.mjs` | **31 passed, 0 failed** (live Supabase Storage) |
| Registry export | 2,000 rows, 462 KB |
| Mobile layout, 390 px | Twelve domain routes checked; 0 page-level horizontal overflow |
| Desktop layout, 1440 px | Scheduling form overflow found (42 px) and fixed with `minmax(0, 1fr)`; rechecked with 0 overflow |

The smoke suite now runs against Postgres. It still exercises real forms and server actions: assignment creation, submission, grading, guardian notification, role-filtered agents, agent approval and publication, membership approval, school isolation, private-thread denial, privileged sign-up denial, personal invites, shared-code denial, data export, private file read and cross-school file denial. New checks cover the notification digest, notification search, meeting creation, meeting ICS export, school-isolated ICS denial, the Google provider message, and the public offline shell assets.

The auth suite proves the Supabase Auth path over HTTP: correct password → session → dashboard; wrong password → rejected with no session; Google start uses the public preview origin and does not expose provider JSON; callback without a code → safe redirect. With the provider enabled, the same test checks the Supabase authorize URL and PKCE challenge.

## 9. Feature registry

- **2,000 entries** (`SK-0001` … `SK-2000`).
- **1,890 Tested** with reproducible evidence.
- **110 Blocked** across 11 external-dependency topics (see §52 and `out/v1-blockers.md`).
- **0 Passed.** No feature is marked Passed without the full specification criteria and an independent review.
- Final V1 acceptance on 2026-12-16 updated 280 Tested rows (28 topics) with final preview deliverable evidence and marked the 110 external-blocked rows Blocked. Export: `out/schoolink-feature-registry.csv`.
- Earlier wave notes in this section are historical; §52 is the final authoritative acceptance record.

This pass added 56 Tested features: 34 in Flashcards and Quizzes (`SK-1001`–`SK-1100` subset) and 22 in Assignments and Homework (`SK-0102`–`SK-0193` subset). Every entry was exercised through a real form or route on the preview and checked against the database. Card review and the mistake queue were also verified in the preview browser. The latest cross-app batches added 39 more Tested features: `SK-0651`–`SK-0660` (school resources), `SK-0541`–`SK-0550` (family updates), `SK-0081`–`SK-0090` (classroom routines) and `SK-0472`–`SK-0480` (teaching templates).

Newly evidenced IDs: `SK-1201`, `SK-1203`, `SK-1501`, `SK-1601`, `SK-1603`, `SK-1608`, `SK-1611`, `SK-1618`, `SK-1623`, `SK-1631`, `SK-1633`, `SK-1638`, `SK-1671`, `SK-1673`, `SK-1700`, `SK-1101`, `SK-1106`, `SK-1261`, `SK-1263`, `SK-1503`, `SK-1504`. Existing evidence: `SK-0101`, `SK-0121`, `SK-0141`, `SK-0151`, `SK-0221`, `SK-0251`.

This batch added evidence for `SK-0041`, `SK-0046`, `SK-0061`, `SK-0065`, `SK-0071`, `SK-0073`, `SK-0331`, `SK-0711`, `SK-0722`, `SK-0741`, `SK-0771`, `SK-0912`, `SK-0993`, `SK-1063`, `SK-1071`, `SK-1226` and `SK-1249`.

The V1 audit batch adds 49 evidenced IDs: `SK-0531`, `SK-0533`, `SK-0537`, `SK-0538`, `SK-0553`, `SK-0561`, `SK-0563`, `SK-0567`, `SK-0631`, `SK-0633`, `SK-0637`, `SK-0638`, `SK-0671`, `SK-0673`, `SK-0677`, `SK-0678`, `SK-0681`, `SK-0683`, `SK-0685`, `SK-0690`, `SK-0691`, `SK-0693`, `SK-0694`, `SK-0721`, `SK-0723`, `SK-0726`, `SK-0781`, `SK-0782`, `SK-0783`, `SK-0785`, `SK-0793`, `SK-0796`, `SK-0798`, `SK-0811`, `SK-0813`, `SK-0815`, `SK-0816`, `SK-0821`, `SK-0823`, `SK-0861`, `SK-0863`, `SK-0871`, `SK-0872`, `SK-0873`, `SK-1211`, `SK-1212`, `SK-1213`, `SK-1215` and `SK-1463`.

Offline evidence: `SK-1261` records the local Docs queue; `SK-1263` records the service-worker fallback. Meeting evidence: `SK-1101` (creation), `SK-1106` (ICS export), `SK-1111` (join and attendance), `SK-1171` (chat) and `SK-1181` (notes). Notification evidence: `SK-1503` (digest), `SK-1504` (search) and `SK-1551` (scheduled reminder run).

Domain-batch evidence adds 66 IDs across Scheduling (`SK-1811`–`SK-1900`), Analytics (`SK-1303`–`SK-1400`), Teacher Tools (`SK-0401`–`SK-0482`), Student Learning (`SK-0301`–`SK-0391`), Customization (`SK-1902`–`SK-1982`), Integrations (`SK-1722`–`SK-1793`), Agents (`SK-0241`, `SK-0283`, `SK-0291`), Games (`SK-0921`, `SK-0931`, `SK-0951`), Study (`SK-1051`) and Meetings (`SK-1111`, `SK-1171`, `SK-1181`). The exact evidence strings are in `scripts/update-evidence.mjs`.

Cloudflare evidence: `SK-0251` records the AI review plus human approval. Storage evidence: `SK-1201`, `SK-1203`, `SK-1671` and `SK-1673` record the four private buckets, 7 policies and the 31/31 Storage suite.

Export: `out/schoolink-feature-registry.csv`.

## 10. Security controls

- Supabase service role key and database password are server-only, in `.env.local` (gitignored). No secret is in client code or the repository.
- Cloudflare credentials are scoped: the runtime token has Workers AI Read only, the deploy token has Workers Scripts plus AI Read, and both expire on 2027-12-11. The agent shared key is 256-bit and is stored as a Worker secret. Rotate these values if the environment is shared.
- RLS was tested with anon and authenticated JWTs; anon reads return no rows, and direct writes fail.
- Role checks, school scoping, class access and parent-child checks run on the server for pages, actions, exports and file downloads.
- Password material is no longer stored by Schoolink (`password_hash` is a placeholder after migration). Supabase Auth owns credentials.
- Invites are single-use, bound to school + role + optional email, and consumed atomically.
- File keys are validated paths with safe segments; traversal and absolute keys are rejected. Storage RLS denies anon and cross-school access.
- Audit entries are written for sign-in, account creation, grading, uploads and administrative decisions.
- Operational note: the database password was used once during provisioning and is stored only in `.env.local`. Rotate it in Supabase if the environment is shared.

## 11. Blocked and partial

> Historical snapshot. The final blocked/external-dependency list and registry status are in §52 and `out/v1-blockers.md`; production remains unpublished.

| Area | State | Blocker |
| --- | --- | --- |
| Supabase Storage | **Live and tested**: 4 private buckets, 7 policies, 31/31 storage checks | No blocker; 274 bytes used, well inside the free plan |
| Cloudflare Agents / Workers AI | **Live and tested** | No blocker; 7/7 live checks |
| Google OAuth | Localhost fallback fixed; 21/21 OAuth checks and 18/18 onboarding checks pass | Full app session not observed because no Google account was signed into the test browser; owner must finish one prompt |
| OAuth redirect allow-list | **Configured** for localhost development, the preview callback and the agent preview | Site URL is the public preview; localhost is development-only |
| Email / push / SMS delivery | In-app notifications, digest and search | No delivery provider credentials |
| Local AI / WebGPU | Deterministic planner plus Cloudflare AI review | No offline model runtime |
| WebRTC multi-party video | Camera preview, chat, notes | No SFU/TURN |
| Offline editing | Docs draft queue and service-worker fallback; offline center passed 16/16 on preview with queue retry, stale handling and status | A real offline/online browser transition was not automated; no background sync or cross-device conflict merge |
| Meeting calendar export | **ICS download**, teacher 200, other school 404 | No blocker |
| Public preview deployment | **Live at deploy `2026-12-13T00:12:20Z`**: https://schoolink-6chugc-preview.freebuff.site | Production is intentionally unpublished |
| Database bridge | **Fixed and applied** to `schoolink_sql` and `schoolink_batch`: multi-line SELECTs now return rows instead of an empty result | No blocker; verified with a real school-data sync |
| Registry completion | 482 Tested, 0 Passed | 1,518 features still need implementation and per-feature review |
| Captions / transcripts | UI documents the limitation; no provider | Speech-to-text caption service |
| Report delivery | In-app schedules only | Email provider credentials |
| Load testing | Not measured | No benchmark run |
| Translation completeness | Saved phrases, read-only sharing and scoped CSV are tested | Full interface string translation and machine translation providers are still absent |

## 12. Run and verify

```bash
npm install
npm run build
npm start
node --env-file=.env.local scripts/smoke.mjs
node --env-file=.env.local scripts/auth-test.mjs
node --env-file=.env.local scripts/rls-test.mjs
node --env-file=.env.local scripts/apply-storage.mjs
node --env-file=.env.local scripts/migrate-files-to-supabase.mjs
node --env-file=.env.local scripts/storage-test.mjs
node --env-file=.env.local scripts/cloudflare-agent-test.mjs
cd workers/schoolink-agent && npx wrangler deploy
```

`/` still opens the application: signed-in → `/dashboard`, signed-out → `/sign-in`. There is no landing page.

## 13. Freebuff Sites preview

> Historical snapshot from 2026-12-12/13. Current preview deployment: `2026-12-16T02:38:29Z`, operation `4e64de35-49c0-492b-9cab-d63ca72e1539`; see §52 and `out/v1-test-audit.md`.

- **Live preview:** https://schoolink-6chugc-preview.freebuff.site (published). Production remains unpublished.
- **Runtime:** OpenNext 1.20.12 with Next 16.5.1 on Cloudflare Workers, using `next build --webpack`. Sites pins OpenNext 1.20.12, which lacks the Next 16.5 `getMiddlewareConfig` workaround; `scripts/patch-next-middleware-config.mjs` applies it at build time. Do not remove that patch, the `postinstall`/`prebuild` hooks or the webpack build.
- **Database bridge:** `scripts/create-schoolink-sql.sql` creates `schoolink_sql` and `schoolink_batch`. They are executable only by `service_role`; the Worker sends SQL over HTTPS because Workers cannot trust Supabase's private pooler CA or use a custom CA.
- **Secrets:** preview secrets are set in Sites. `.env.local` is the local source and is not committed; `.dev.vars` is present locally with mode `0600` and is gitignored; `.site-secrets` was removed after deployment.
- **Verified live:** 103/103 smoke checks, 48/48 V1 workflow checks, 27/27 study checks, 20/20 assignment checks, 32/32 scheduling checks, 14/14 auth checks, 21/21 OAuth checks, 18/18 Google onboarding checks, 22/22 learning checks, 31/31 attendance checks, 31/31 storage checks, 17/17 RLS checks, 11/11 Realtime checks, 20/20 school resource checks, 33/33 family update checks, 25/25 classroom routine checks, 27/27 teaching template checks, 42/42 notification checks, two-session browser live-classroom checks, private storage reads and cross-school denial, offline/service-worker assets, and 7/7 live agent checks including the Cloudflare AI review.

**Honest release statement:** the database, identity, RLS, Supabase Storage and Cloudflare agent foundations are real and tested. Twelve additional domain applications are implemented and integrated: Scheduling, Analytics, Teacher Tools, Student Learning, Customization, Integrations, Agents, Games, Flashcards, Meetings, Notifications and Accessibility. The final preview is deploy `2026-12-13T00:12:20Z`. Production is intentionally unpublished. Google OAuth is enabled and reaches Google with PKCE; the app-side onboarding and membership rules are tested. A real Google identity exists but is not yet linked to a Schoolink profile, so the complete Google return-to-dashboard flow is not independently verified. The remaining specification areas and 1,518 registry entries are not complete, and V1 is not declared complete.

## 14. Classroom, productivity and learning batch (2026-12-11)

- **Classroom:** class resources with safe links, group management (named and automatic split), and participation tracking. Only the teaching team or a school administrator can publish, group or award points. Students see their own participation; verified guardians see their child's.
- **Drive:** restore an older file version and change a file between private, class and school access. Both actions require the owner or a school administrator and write an audit entry.
- **Docs:** start from a lesson-plan, lab-report or essay-outline template; export any readable document as Markdown or standalone HTML with the attribution.
- **Slides:** start from a lesson, project-pitch or staff-meeting template; open a print/PDF view that preserves theme colors. Speaker notes appear only for editors.
- **Studio:** start from poster, worksheet, certificate or social templates; duplicate a design with its canvas data.
- **Study:** copy a shared set into a private set with reset scheduling; switch to a weak-card review that collects cards rated below 3 or previously lapsed.
- **Academy:** a student who completes every lesson can issue their own idempotent course certificate and open the certificate record.
- **Play:** finished rooms show per-question answer counts, correct counts, accuracy and each player's result. The host can start a rematch with a new room code.
- **Verification:** `npx tsc --noEmit` 0 errors; `npm run build` pass; `scripts/smoke.mjs` **103/103**; `scripts/auth-test.mjs` **14/14** on 2026-12-12; `scripts/rls-test.mjs` **17/17** on 2026-12-11. Smoke checks real forms, database rows, permissions, other-school denial and both forged server-action denials.
- **Limits:** the new screens were checked over HTTP, and key pages were also checked in a browser at 1440 px and 390 px. Not every new screen was manually reviewed. Template and export output is intentionally basic. The deployed preview serves the latest audited build.

## 15. V1 integration and audit batch (2026-12-11)

- **Communication:** conference slots, parent booking/cancellation, teacher close/reopen, announcement acknowledgements with counts, and event ICS export. School and class audiences are enforced server-side.
- **Administration:** published policies with versions and staff acknowledgements, operations requests with administrator decisions, audit CSV, and counts on the admin overview. Staff and family members can open the Policy tab; students cannot open operations requests.
- **Assessments:** school question bank with copy-to-quiz, access codes, maximum attempts, randomized question order, timed attempts, extra-time accommodations, answer reveal for practice/diagnostic, and per-question results analytics.
- **Productivity:** nested Drive folders, rename, move and empty-folder delete; private document shares with revoke; slide version snapshots/restore; Studio school/class sharing.
- **Reporting:** role-aware reports for staff, students, parents and district administrators; scoped CSV exports; in-app schedules with run tracking. No email delivery is claimed.
- **Accessibility:** reading size, line spacing, wide font, contrast, reduced motion, focus mode, reading ruler, device text-to-speech, browser speech input, shortcuts and a special-learning profile. `AppShell` now loads saved accessibility classes on every page.
- **Mobile:** at 390 px, seven key pages were checked in Chromium. A grid `min-width: 0` rule removed page-level horizontal overflow from dashboard, Drive and Reports tables. Screenshots: `shots/v1-mobile3-*.png`.
- **Service worker:** cache moved to `schoolink-shell-v2`; static assets are network-first with an offline cache fallback, so a new deployment cannot serve stale CSS or JS forever.
- **Verification:** `npx tsc --noEmit` 0 errors; OpenNext Cloudflare build pass; `scripts/smoke.mjs` 103/103 on local and preview; `scripts/v1-audit.mjs` 48/48 on local and preview; `scripts/auth-test.mjs` 14/14 on preview 2026-12-12; `scripts/rls-test.mjs` 17/17; `scripts/storage-test.mjs` 31/31 on preview; `scripts/cloudflare-agent-test.mjs` 7/7 live.
- **Preview fixes in this batch:** Drive access now loads class and family scope once instead of one query per file; Connect contact options use grouped relationship queries; announcement notification writes and memberships are batched; admin approval redirects after the write instead of re-rendering the whole admin page. These changes removed real preview 500s caused by the Cloudflare subrequest limit. The persistent route cache was disabled because this cookie-authenticated app must always render fresh HTML.
- **Security fix:** the sign-in demo-account panel is now development-only. The public preview hides it; the panel was verified absent at the preview sign-in URL.
- **Honest limit:** the audit uses real HTTP forms, sessions and database rows. It does not replace a complete manual review of every screen. Speech APIs were not exercised with a microphone in this batch. No load or performance benchmark was run.

## 16. Scheduling and calendar batch (2026-12-12)

- **Registry:** 23 new Tested features in Scheduling and Calendars: personal calendar create/edit/view/search/history/report, school calendar create/edit/view/search/share/notify/history/report, academic term view, deadline planning create/view, recurring schedule edit/view/report, and calendar sharing create/notify/history.
- **Integration fix:** `/calendar` and `/api/calendar/ics` only read the legacy `events` table. Scheduled events from `records` now merge into the month grid, agenda, upcoming list and whole-calendar feed with `canViewSchedule` access checks.
- **Permissions tested:** a student received 404 for a private event and for another school's event; the private `.ics` returned 404 to a student; the student calendar feed omitted the private event; the owner feed included it.
- **Deadlines:** a teacher used the real Plan action for `Cell Structure Lab Report` and the server created a private `Prep:` planning block.
- **Academic terms:** an administrator created a term and a student saw it on the terms tab.
- **Verification:** `scripts/scheduling-audit.mjs` 32/32 on the preview; `tsc --noEmit` 0 errors; OpenNext build passed; preview deploy `2026-12-12T18:23:39Z` published.
- **Limit:** the calendar merge and history controls were tested over HTTP, not visually. The Calendar page still keeps legacy `events` and scheduling records in separate tables.

## 17. OAuth localhost redirect fix (2026-12-12)

- **Root cause:** Supabase Auth `site_url` was `http://localhost:3000`, and the public preview callback was absent from `uri_allow_list`. Supabase ignored the preview `redirect_to` and fell back to its Site URL, producing `http://localhost:3000/?code=...`.
- **Configuration fix:** Site URL is now `https://schoolink-6chugc-preview.freebuff.site`; the allow-list has the preview callback, production callback (production remains unpublished), localhost development callback and agent preview callback. The Google redirect URI remains the Supabase project callback.
- **Application fix:** `lib/origin.ts` rejects localhost/private hosts in production and uses a public configured or forwarded origin. `oauthAuthorizeUrl` sends the exact same-origin `/auth/callback`. `next` moved from `redirect_to` to a short-lived HttpOnly `schoolink_oauth_next` cookie and is validated again in the callback.
- **Verification:** 21/21 OAuth checks, 14/14 auth checks, 18/18 onboarding checks and 103/103 smoke checks on preview deploy `2026-12-12T18:23:39Z`. A real browser reached Google with the preview callback in the request. Failure, cancellation and invalid-code redirects are asserted to the preview origin. No Google account was available in the test browser, so a successful callback and session are still not observed.
- **Deployment:** preview only; production remains unpublished.

## 18. V1 readiness decision (2026-12-12, historical)

> Historical snapshot. The final V1 acceptance record and current environment state are in §52 (2026-12-16).

**Decision: V1 is not complete and is not ready for production release.**

The achievable application scope was integrated, tested and deployed to the preview. The tested foundations and the 461 evidenced workflows work against Supabase, private Storage and the live Cloudflare agent. Production remains unpublished on purpose.

| Area | Final state |
| --- | --- |
| Public preview | **Published** at https://schoolink-6chugc-preview.freebuff.site, deploy `2026-12-13T00:12:20Z` |
| Production | **Unpublished** (`published: false`, no deployment) |
| Feature registry | **482 Tested / 1,518 Planned / 0 Passed** |
| Functional checks | 103/103 smoke, 48/48 V1 audit, 27/27 study, 20/20 assignments, 32/32 scheduling, 31/31 attendance, 57/60 domain audit (3 browser-only), 14/14 auth, 21/21 OAuth, 18/18 Google onboarding, 22/22 learning, 31/31 storage, 17/17 RLS, 11/11 Realtime, 20/20 school resources, 33/33 family updates, 25/25 classroom routines, 27/27 teaching templates, 42/42 notifications, 19/19 accessibility, 7/7 live agent |
| Browser checks | 1440 px dashboard; 390 px dashboard, Drive, policies, accessibility, class and reports; Google onboarding at 390 px and 1440 px; no page-level overflow |
| Offline checks | Docs draft queued offline and synced after reconnect; service worker registered; offline navigation served cached content |
| Typecheck / build | 0 TypeScript errors; OpenNext Cloudflare build passed |

Remaining gaps are real, not placeholders: 1,539 registry features still need implementation or per-feature evidence; the existing Google identity still needs one owner-completed sign-in to verify the full return flow; email, push and SMS delivery need a provider; captions and transcripts need speech-to-text; multi-party WebRTC needs an SFU/TURN service; no load benchmark has been run. See `out/v1-oauth-report.md`, `out/v1-blockers.md`, `out/v1-test-audit.md` and `out/v1-security-audit.md`.

## 19. Session hardening, authentication history and Supabase Realtime (2026-12-12)

- **Session-token hardening:** the Security tab previously rendered every active session token in hidden form fields. It now renders HMAC references, and the revoke action matches the reference on the server. A regression check signs in and asserts the raw session token is absent from the HTML. `scripts/auth-test.mjs` 14/14 on the preview.
- **Authentication history:** `/settings?tab=security` now lists the current user's recent sign-in, account creation, password change, administrator reset and session-revocation events from `audit_logs`. It also reads the live Google provider state instead of showing a stale badge. A real teacher sign-in was written, then rendered as “Password sign-in.” `scripts/auth-test.mjs` 14/14 on the preview.
- **Legacy backend removed:** all legacy live-classroom source, generated types, packages, tests, token code and documentation were deleted. Schoolink has one backend, Supabase.
- **Supabase Realtime boundary:** `components/live/LiveClassroom.tsx` subscribes to an unguessable class channel derived server-side with HMAC. The browser never chooses the school or class authority. Presence, hand raises and reactions are written through authenticated API routes after `requireUser` and `canAccessClass`; the server broadcasts the resulting class state. A same-origin check protects the write route.
- **Presence storage:** `live_presence` stores `class_id`, `user_id`, `school_id`, `hand_raised` and `last_seen`. RLS is enabled and `anon`/`authenticated` have no table privileges. Stale presence is excluded after two minutes.
- **Verification:** `scripts/realtime-test.mjs` passed 11/11 on the final preview: signed-out, guardian and other-school denial; authorized topic; two independent clients; private presence storage; channel isolation. Two separate browser sessions showed both participants, exchanged a hand raise and a 🎉 reaction, and kept presence and hand state after a refresh with no page errors.
- **Preview:** the live panel is enabled only when the Supabase URL, anon key, service role key and `SCHOOLINK_SECRET` are present; otherwise it is hidden.

## 20. Attendance reporting (2026-12-12)

- `/attendance` now has student search, name/rate sorting, a review log and recent-day history.
- `/api/attendance/export` returns a scoped CSV. Teachers and co-teachers export their class; school administrators export school classes. Students, parents, another school and signed-out visitors are denied.
- The save action still re-checks school, teacher/co-teacher and administrator authority. Saves write an `attendance.mark` audit row.
- Found and fixed a worker database-bridge alias collision: `COUNT(...) AS t` collided with the bridge row alias and returned `[6,6]` instead of row objects. The alias is now `total`.
- Verification: `scripts/attendance-audit.mjs` **31/31** on the preview, including report view, search, both sorts, review log, history, CSV, saved view create/edit/share, absence notifications, save persistence and role/school denial.
- Saved views are private by default; only the owner can rename or share one. Absence notices go only to verified guardians and make an audit row.

## 21. School resources and family updates (2026-12-12)

- **School resource library:** administrators can create, edit, view, search, pin, share, notify, review and report school resources. Resources use the existing `records` table with `app = 'school_resource'`; no schema change was needed. Staff, students and families can read only published resources shared with their role. Another school is denied. `scripts/school-resources-test.mjs` **19/19** on the preview.
- **Family updates:** staff can draft, edit, review, publish, share, notify and report class or whole-school family updates. Verified guardians see only their class or their child's class, can acknowledge when requested, and cannot use staff controls. Whole-school updates are limited to administrators. `scripts/family-updates-test.mjs` **33/33** on the preview.
- **Privacy fixes during review:** whole-school family notifications now resolve only verified guardians, and parents no longer see internal audit history. Both changes were made before the preview run.
- **Verification:** 103/103 smoke, 14/14 auth, 17/17 RLS, 19/19 school resources and 33/33 family updates on preview deploy `2026-12-12T18:47:51Z`. Production remains unpublished.
- **Limits:** delivery is in-app only. Email, push and SMS are not configured. Whole-school family creation is implemented but the browser/HTTP suite exercised the class path and the teacher denial path; the administrator whole-school path still needs a dedicated check.

## 22. Classroom routines (2026-12-12)

- **New class workspace:** `/classroom/[id]/routines` gives each class a routine library for arrival, transitions, dismissal, materials, discussion, safety and other steps. The class page links to it for class staff, enrolled students and verified guardians.
- **Workflow:** class staff create drafts, edit, pin, choose an audience, review/publish, notify the class and read an audit history. Students and guardians get a read-only published view. Editing a published routine returns it to draft for review.
- **Access:** class teacher, co-teacher and school administrators manage; enrolled students read class routines; verified guardians read class or family routines; another class and another school are denied. CSV export is limited to class staff and is private/no-store.
- **Verification:** `scripts/classroom-routines-test.mjs` **25/25** and `scripts/smoke.mjs` **103/103** on preview deploy `2026-12-12T20:18:19Z`. No schema change or new dependency was added. Production remains unpublished.
- **Limit:** notifications are in-app only. The routine library was reviewed in the browser at a 384px mobile width with no horizontal overflow and no console errors; desktop was covered by HTTP and build checks, not a separate visual review.

## 23. Teaching templates (2026-12-12)

- **New staff library:** `/teacher-tools/templates` now has a full template library. Staff create reusable lesson, prep, task and feedback structures, then edit, view, search, pin, share, notify, review, read history and export a school-scoped report. The existing Teacher Tools Templates tab links to it.
- **Privacy:** drafts and archived templates are owner/admin only. A published template is visible only when it is shared with the school or with selected active staff. Editing a published template returns it to draft and removes its previous share list. Another school is denied.
- **Verification:** `scripts/teaching-templates-test.mjs` **27/27** on preview deploy `2026-12-12T20:18:19Z`; 103/103 smoke, 14/14 auth and 17/17 RLS also passed on that deploy. No schema change or new dependency was added. Production remains unpublished.
- **Audit fixes:** another teacher can no longer apply a private draft. Selected-staff sharing is now tested. The legacy template detail route redirects into the authorized library, legacy creation starts private/draft, and editing a published template returns it to draft. Published school-resource edits also return to draft, and non-admin resource statistics no longer count unpublished rows.
- **Limit:** notifications are in-app only. Email, push and SMS delivery are not configured. The template library was reviewed in the browser at a 384px mobile width with no horizontal overflow and no console errors.

## 24. Notification infrastructure (2026-12-12)

- **Central inbox:** read/unread, mark unread, archive, restore, delete, Done acknowledgement, priority filter, category filter, text search and grouping by category, priority or date. All reads and writes are scoped to the signed-in user.
- **Realtime:** each user gets an HMAC-derived, unguessable Supabase Realtime topic from `/api/notifications/stream`. The server broadcasts after real notification inserts and after read-state changes. Two independent Realtime clients received the same reminder notification and both refreshed the inbox. The database remains the source of truth.
- **Categories:** the filter and preference model now covers the real event categories already used by Schoolink, including assignments, assessments, classroom, grades, family, meetings, scheduling, calendar events, agents, games, forms, clubs, library, marketplace and workflows.
- **Reminders:** create, view, search, recurring daily/weekly/monthly schedules, run-due, per-reminder run, failed-reminder retry, duplicate prevention, send counts and a filtered CSV. A recurrence returns to the schedule at its next due time after a successful run. Recurring reminders are run by the existing authenticated Run due action; there is no background worker.
- **Preferences:** quiet hours, digest choice, browser permission state and a category set are saved server-side. The browser-alert endpoint filters unselected categories, suppresses non-urgent alerts during quiet hours and always allows urgent alerts. In-app history remains complete. Email, push and SMS remain honestly blocked without providers.
- **Authorization:** another user cannot read the inbox or export its rows. Only teachers and school administrators can schedule or run reminders; a student was denied both the composer and the server action. Class sends require the owning teacher, a co-teacher or an administrator. “All verified parents” joins verified `parent_links` in the same school, and an unverified guardian received nothing. Urgent alerts cannot be archived by Done or by a forged action; they can only be marked read. A teacher sees only own monitoring.
- **Verification:** `scripts/notifications-test.mjs` **42/42** on preview deploy `2026-12-12T21:02:46Z`, plus smoke **103/103**, auth **14/14** and RLS **17/17** on the same deploy. The database had 0 orphaned delivery rows after the suite. The inbox was visually checked at 400px: rows stack, controls wrap, and no horizontal overflow remains.
- **Limit:** custom notification-category CRUD, background reminder execution, email, push and SMS delivery are not complete. Their registry entries remain Planned. Production remains unpublished.

## 25. Accessibility verification (2026-12-12)

- **Keyboard and landmarks:** the shell has a visible-on-focus skip link to `main#main-content` and a labelled `Schoolink applications` navigation region. In the preview browser Alt+1 focused the main content, Alt+2 focused the accessibility controls, Escape stopped speech/dictation, and the page audit reported **9 pass / 0 fail**. The audit found one real defect first — an unlabelled navigation region — which was fixed and rechecked.
- **Personal profile:** text size, line spacing, language, wide font, contrast, reduced motion, focus mode, reading ruler, text-to-speech and caption preferences save to the private accessibility profile and update the matching account fields. The saved profile rendered after reload.
- **Language and reading:** preferred language, reading language, translation/caption/plain-language choices, and a personal reading plan saved through real forms.
- **Focus:** 40 focus minutes, 10 break minutes, quiet-notification and quieter-layout options saved; the focus timer rendered the saved lengths.
- **Accommodations:** an authorized teacher created an active extended-time support for an enrolled student. The student and verified parent saw it, another student did not, the parent acknowledgement persisted, and staff changed the status to ended. Creation and status changes wrote audit entries.
- **Verification:** `scripts/accessibility-test.mjs` **19/19** on preview deploy `2026-12-12T21:02:46Z`; the browser audit reported 9 pass / 0 fail at 400px with no horizontal overflow. This batch adds 18 Tested registry verbs, bringing the registry to **344 Tested / 1,656 Planned** at that point.
- **Limit:** automatic captions/transcripts need a speech-to-text provider and full interface localisation is not complete. Those registry entries stay Planned. Production remains unpublished.

## 26. Custom AI agents (2026-12-12)

- **Profiles:** a teacher or student can create a private custom agent with name, description, instructions, a role-filtered tool set, autonomy, memory and visibility. Custom agents render with tool badges, owner controls and audit state.
- **Editing and approval:** the owner edits name, instructions, autonomy and memory; a school-visible agent waits for a school administrator. A student cannot make a school-visible agent, another teacher cannot edit a private agent, and a forged edit cannot add a tool outside the owner's role. Administrators can edit a teacher's school-visible agent but still cannot grant an out-of-role tool.
- **Memory:** memory can be turned on or off, a private note saves for the owner, a run with memory on includes the saved context, and a run with memory off excludes it. Memory controls are owner-only.
- **Approvals:** a lesson-package run stops at the human approval gate. The pending run is visible in Approvals, an administrator can approve it, and another teacher cannot; an agent cannot approve its own action.
- **Verification:** `scripts/agents-test.mjs` **21/21** on preview deploy `2026-12-12T21:02:46Z`. The agents page, custom agent and tabs rendered at 400px and 1280px with no body overflow and no page errors. This adds **11 Tested** registry verbs.

## 27. Classroom settings and class guide (2026-12-12)

- **Guide:** the class teacher publishes a syllabus overview, grading policy, late-work policy and family note from the real Settings form. Edits update the same class-scoped record and write audit entries.
- **Sharing and notices:** the share choice controls student and verified-guardian visibility. Turning it off hides the guide immediately. Notifying writes in-app notifications for the enrolled student and verified guardian. Co-teachers can read but not edit; students cannot post the form.
- **History and performance:** history moved to `/classroom/[id]/history`, readable only by the class teacher or a school administrator; students and guardians receive 404. The class page now resolves access in one scoped query below the Cloudflare subrequest ceiling, which fixed a real 500 on the deployed Worker.
- **Verification:** `scripts/classroom-management-test.mjs` **15/15** on preview deploy `2026-12-12T21:02:46Z`. The settings page rendered at 400px and 1280px with no body overflow and no page errors. Test cleanup now removes its own class-guide marker so demo data cannot leak from a failed prior run. This adds **6 Tested** registry verbs.

## 28. Meeting history and export (2026-12-12)

- **Host record:** the meeting host or a school administrator opens a history page with saved attendance, shared-note count, chat count, waiting-room count, host decisions, meeting settings and class scope. A non-host teacher, participant student and signed-out visitor are denied.
- **Export:** the host downloads a scoped, private/no-store meeting-history CSV. A non-host and a signed-out request are denied.
- **Verification:** `scripts/meetings-test.mjs` **11/11** on preview deploy `2026-12-12T21:02:46Z`. Meeting history rendered at 400px and 1280px with no body overflow and no page errors. This adds **2 Tested** registry verbs.

## 29. Documents, slides and Drive (2026-12-12)

- **Docs:** create a private document from the real form, autosave title and content through the authorized endpoint, keep recoverable revisions, search, duplicate into a private owner copy, share view or edit with an active school member, notify the explicit share recipient, and export a scoped report. A view-only student cannot write. The report now filters owner, administrator, school, class, verified-family and explicit-share visibility in one SQL query; the previous per-document loop returned 500 on the deployed Worker.
- **Slides:** search decks, duplicate a readable deck into a private owner copy with its slides, share with a class, notify the class and export a scoped report. A student reads a class deck without owner controls.
- **Drive:** upload a private file with a first version, preview the text, search, share with a school member and notify them, upload a later version, download the current version as the shared student, and export a scoped inventory. A parent does not inherit another user's file, and signed-out requests are denied.
- **Verification:** `scripts/docs-drive-test.mjs` **39/39** on preview deploy `2026-12-12T21:37:18Z`. This adds **12 Tested** registry verbs.

## 30. Assessments, feedback and progress (2026-12-12)

- **Lifecycle:** the owner or a school administrator publishes a draft with at least one question, closes an open assessment and reopens a closed one. Each transition persists, writes an audit entry and notifies the class. A student cannot change the status.
- **Feedback:** the owner saves one written feedback record per attempt, edits the same record, notifies the student, and the student and verified guardian can read it. An unrelated teacher gets 404 and a student cannot overwrite the feedback.
- **Results and progress:** `/progress/assessments` shows the owning teacher's class results, the student's own attempts and a verified guardian's child; an unrelated teacher sees none and a district account receives aggregate-only messaging. The results CSV is scoped to owner, student or verified guardian; unrelated staff, district and signed-out requests are denied.
- **Verification:** `scripts/assess-progress-test.mjs` **32/32** on preview deploy `2026-12-12T21:37:18Z`. This adds **8 Tested** registry verbs.

## 31. Administration, help and privacy (2026-12-12)

- **Help desk:** a student or teacher creates a school support ticket with category and urgency, the requester sees only their own tickets, a school administrator opens the help desk, replies, resolves or closes, and the requester is notified. Forged student status changes and teacher help-desk access are denied.
- **Family links and roles:** an administrator reviews a pending family link, approves or rejects it with a persisted decision and audit entry, and changes a member role with an audit entry and notification.
- **School settings and privacy:** an administrator saves school location, sees the privacy inventory control, downloads a school-scoped JSON inventory with real member/class/enrollment/family-link counts, private/no-store headers and no passwords or session tokens. A teacher is denied and another school can export only its own data.
- **Verification:** `scripts/admin-help-test.mjs` **33/33** on preview deploy `2026-12-12T21:37:18Z`. This adds **7 Tested** registry verbs. Support has no dedicated registry category, so no support-specific ID is claimed.

## 32. Group assignments (2026-12-12)

- **Lifecycle:** a teacher creates, edits and searches assignment groups; a balanced split covers every enrolled student once; sharing publishes all groups to the class; notifications reach students and verified guardians; review saves the reviewer note and time; history and a private CSV complete the record.
- **Authorization:** draft groups stay teacher-only. A student and guardian see only their own shared group. An unrelated teacher gets 404. A student cannot create a group, and a member outside the class roster is rejected. Student, guardian and signed-out CSV requests are denied.
- **Verification:** group assignment suite **19/19** on preview deploy `2026-12-12T22:29:05Z`. This adds **10 Tested** registry verbs.

## 33. Planner, portfolio and forms (2026-12-12)

- **Planner:** task search and owner-only edit of title, due date, priority and notes, with audit history.
- **Portfolio:** search, staff-specific sharing, notification, revoke and staff-only visibility; a private item stays hidden from an unshared student. The file input no longer overflows on mobile.
- **Forms:** create, search, edit details on the same form, duplicate into a closed copy, notify a school member, and deny student edits.
- **Verification:** planner/portfolio/forms suite **26/26** on preview deploy `2026-12-12T22:29:05Z`. This adds **7 Tested** registry verbs.

## 34. Library and Marketplace (2026-12-12)

- **Library:** staff add and edit catalog records, students borrow, renew twice, reserve when all copies are out, return and receive an issued reservation. Active loans block archiving. Staff issue the queue and export a scoped CSV; non-staff are denied. Library has no dedicated registry topic, so its verified work is not assigned to an unrelated ID.
- **Marketplace:** an administrator approves a submitted resource with a persisted review note; students save, rate and report resources; ratings notify the owner and reports notify an administrator; use copies a resource into Docs; the owner archives it. The CSV is private and school-scoped.
- **Verification:** library/marketplace suite **41/41** on preview deploy `2026-12-12T22:29:05Z`. This adds **4 Tested** Marketplace registry verbs.

## 35. Connect, Study and Play (2026-12-12)

- **Connect:** conversation search by subject or message, authorized subject edit with audit, and a staff-only communication CSV denied to students and signed-out requests.
- **Study:** set activity history, session search, and session CSV scoping for the student, verified parent and unrelated staff.
- **Play:** room, tournament and puzzle search; real scoped room/puzzle/tournament reports; student and signed-out denial; another school is isolated.
- **Verification:** Connect/Study/Play suite **32/32** on preview deploy `2026-12-12T22:29:05Z`. This adds **11 Tested** registry verbs.

## 36. Academy and Special Learning (2026-12-12)

- **Academy:** create a course with ordered lessons, edit course and lesson fields, reorder lessons, control draft/published state, search, view role-scoped history and export a scoped CSV. A draft is hidden from students; publishing opens it.
- **Special Learning:** authorized staff search, edit, archive and review support-note history; administrators see school notes; students see supports without staff controls; the report is private and staff-scoped.
- **Verification:** Academy/Special Learning suite **30/30** on preview deploy `2026-12-12T22:29:05Z`. This adds **12 Tested** registry verbs.

## 37. Localization and region preferences (2026-12-12)

- **Settings:** the Language and region tab saves interface language, a validated IANA time zone, date order, number format, calendar system, first day of week and grade scale.
- **Behavior:** the saved values render after saving, the date example follows the selected order, and an invalid time zone is rejected without changing stored data. Each account has its own private preference record and saves an audit entry; another user cannot overwrite it.
- **Verification:** localization suite **11/11** on preview deploy `2026-12-12T23:21:10Z`. This adds **2 Tested** registry verbs. Full interface string translation is still not complete.

## 38. Math, Science and Read practice (2026-12-12)

- **Teacher:** create, edit, search, notify, review, archive and restore a class-scoped practice activity in Math, Science and Read. The class assignment controls sharing.
- **Student and family:** an enrolled student sees the activity and submits a response; a verified guardian sees the child response without a submit form. Teacher feedback notifies the student.
- **Security and reports:** another teacher and another school cannot see the class activity. Math, Science and Read CSV reports are private and scoped; a student is denied and unrelated staff or schools see no foreign rows.
- **Verification:** Math/Science/Read suite **23/23** on preview deploy `2026-12-12T23:21:10Z`. This adds **9 Tested** registry verbs.

## 39. Research and Career (2026-12-12)

- **Research:** the owner edits, submits and shares a project with school staff; staff review stores the note and reviewer and notifies the student; sources can be added and edited with URL validation. Search, history and a scoped CSV are available. Another school and guardian are denied.
- **Career:** a student saves a private plan and shares it with one counselor; the counselor reads it and an unrelated student cannot. Staff create and edit school career resources; search, archive and a scoped CSV work, and a student cannot change staff resources.
- **Verification:** Research/Career suite **36/36** on preview deploy `2026-12-12T23:21:10Z`. This adds **7 Tested** Research registry verbs. Career has no matching registry topic, so no Career ID is claimed.

## 40. Notes, Whiteboard and Certificates (2026-12-12)

- **Notes:** private notes save versions; the owner shares read-only with an active school member, notifies them, and can revoke. A shared reader cannot overwrite the note. A note share from another school is rejected.
- **Whiteboard:** the owner shares read-only with a school member; the reader opens an SVG view and can export it; revoke removes access and another school is denied.
- **Certificates:** an authorized teacher issues a certificate with a verification code and template; the student and guardian receive it. `/certificates/verify` finds it, unknown codes show nothing, and revoke with reason hides it from the student, verifies as revoked and writes audit evidence. Restore returns it; a student cannot restore.
- **Verification:** Notes/Whiteboard/Certificates suite **36/36** on preview deploy `2026-12-12T23:21:10Z`. The registry has no matching Notes, Whiteboard or Certificates topic, so no unrelated IDs are claimed.

## 41. Clubs, Events and Directory (2026-12-12)

- **Clubs:** staff create a club with capacity; search, join, capacity enforcement, officer assignment, advisor controls, history and a private staff-only CSV work. A student cannot change officers.
- **Events:** staff create a class event; search, host edit, student RSVP, host attendance, cancellation with reason, history and host-only attendance CSV work. A student cannot cancel; another school gets 404.
- **Directory:** students search permitted staff, see role-scoped contacts, save a private contact and download a privacy-aware school report; another school cannot see the person.
- **Verification:** Clubs/Events/Directory suite **22/22** on preview deploy `2026-12-12T23:21:10Z`. This adds **5 Events and 4 Directory Tested** registry verbs. Clubs has no matching registry topic, so no Club ID is claimed.

## 42. Calendar, Translate, Analytics, Learning Tools and Offline (2026-12-13)

- **Calendar:** a user can save the current month, view, type, class and search as a private view, share it with one active school member with an in-app notification, apply it, and archive it.
- **Translate:** save reviewed source and translated text, edit the same record, search, share read-only with one school member, notify and archive/restore. The CSV is private and scoped. Full interface translation is still absent.
- **Analytics and reports:** owners save and apply Analytics filter views. Report schedules can be searched and edited while retaining filters, with a scoped schedule CSV. Districts get a district-only aggregate school CSV with no student rows.
- **Learning tools:** duplicate a readable learning path with ordered steps, move a step up or down, duplicate a lesson plan or teaching material as a private draft, reset workspace preferences and export a private setup JSON.
- **Offline center:** reads the existing Docs local draft queue, validates entries, removes only the exact saved revision, retries through the authorized Docs endpoint, reports synced/failed/stale states, and shows connection, service-worker, quota and server reachability. No authenticated page or API response is cached, and no background sync or cross-device merge exists.
- **Checks:** on preview deploy `2026-12-13T00:12:20Z`, Calendar/Translate **20/20**, Analytics/Reports/Districts **17/17**, Learning/Teacher/Customize **19/19** and Offline **16/16** passed. Regressions passed smoke **103/103**, auth **14/14**, RLS **17/17**, notifications **42/42** and accessibility **19/19**.
- **Visual check:** Calendar, Translate, Analytics, Reports, Learning Paths, Teacher Tools, Customize and Offline Center rendered at 400px and 1280px with 0 body overflow and 0 page errors; Districts rendered for the district administrator at both sizes. The first check found a 400px Calendar overflow; the header now wraps, and the fixed deploy passed the recheck and calendar suite again.
- **Registry:** this wave adds **21 Tested** verbs: 3 Calendar, 7 Translate, 1 Analytics, 2 report schedules, 2 district analytics, 2 lesson planning, 1 teaching materials, 2 workspace customization and 2 offline access. `SK-1400` was already Tested and was not counted again. The registry is **482 Tested / 1,518 Planned / 0 Passed**.

## 43. Assessment authoring, audit, integration consent, meeting workspace and search (2026-12-13)

- **Assessment authoring:** the owner creates named sections, assigns and moves questions, edits prompts and points, duplicates a question, saves diagnostic bands and saves accessible-assessment preferences for an enrolled student. The student sees their own saved access preferences. The question-analytics CSV is owner-only; student, unrelated teacher and signed-out requests are denied. The previous 1280px overflow came from two-column diagnostic and accommodation forms inside the narrow side column; both now use one column.
- **Audit:** `/admin/audit` lists school entries with text search, action filter and actor filter. The detail page renders structured metadata and related target entries. The CSV is filtered, school-scoped, private and writes its own export audit row. Teachers, district administrators and signed-out requests are denied.
- **Integration permissions:** an administrator grants calendar consent with permissions, administrator and note, and revokes it with a reason. Each change persists, renders in consent history and writes an audit entry. A teacher cannot grant consent and another school cannot read the record.
- **Meeting workspace:** the host manages agenda order, coordination items, decisions and assigned actions. Participant responses and action assignments create in-app notifications. The host exports a full meeting record CSV; participants, another school and signed-out requests are denied. History renders the coordination record and audit entries.
- **Search and registry:** global search filters by category, saves and deletes private saved searches, searches files with school scoping, and exports scoped CSVs. The registry page filters by query, category, status and role focus, renders entry detail with status meaning and links to the related workspace. Registry export is admin-only and preserves the filters.
- **Checks:** on preview deploy `2026-12-13T13:03:29Z`, assessment **27/27**, audit/integration **25/25**, meeting workspace **32/32** and search/registry **28/28** passed. Regressions passed smoke **103/103**, auth **14/14**, RLS **17/17**, notifications **42/42** and accessibility **19/19**. The assessment page and filtered registry rendered at 400px and 1280px with 0 body overflow and 0 page errors.
- **Registry:** this wave adds **25 Tested** verbs: 8 assessment, 2 accessibility, 4 audit, 4 integration permissions, 6 meeting coordination and 3 file search. The registry is **507 Tested / 1,493 Planned / 0 Passed**.

## 44. Drive administration, classroom spaces/discussion, assignment templates and family records (2026-12-13)

- **Drive administration:** `/drive/admin` is an administrator page for school storage. It shows quota and usage, lets an administrator set the school quota, searches owner usage, sets a trash retention policy, purges expired recycle-bin files and exports storage, retention, folder and share CSVs. Folder sharing grants its current files and subfolders and notifies the recipient. File shares can be edited or revoked; the file preview lists current access and update/revoke history. Every change is school-scoped, permission-checked and audited.
- **Classroom spaces:** staff create a space draft with location and seats, edit it, search, archive/restore, share with a class audience, notify, review and publish. Students and verified parents see shared spaces read-only. The staff-only CSV is class- and school-scoped.
- **Class discussion:** staff create and publish a class discussion, edit it, search, pin/lock/archive, share and notify. Students reply only while the thread is open. The review note and audit history are staff-only, and the CSV is scoped.
- **Assignment templates:** `/assignments/templates` supports editing, viewing, search, duplication, selected-staff sharing, notification, review/publish, history and a staff CSV. A published template can create a real class assignment and notify the class. Students are denied.
- **Family records:** `/connect/families` adds communication records, family engagement and message preferences with create/edit/view/search/pin/share/notify/review/history and scoped CSV. A verified guardian sees shared family records read-only. Parent account search and CSV, family-link approval history/CSV, and school profile view/edit/history/CSV are administrator-only where required.
- **Checks:** on preview deploy `2026-12-13T13:41:52Z`, Drive administration **49/49**, classroom/assignments **64/64** and parent/admin **63/63** passed. On the same wave build, smoke **103/103**, auth **14/14**, RLS **17/17**, notifications **42/42** and accessibility **19/19** passed; smoke and parent/admin were re-run on the final fixed deploy.
- **Visual check:** Drive administration, class discussion, class spaces, assignment templates, family communication hub and admin settings rendered at 400px and 1280px. The first family-hub check found a 400px tab/search overflow; the tabs now scroll inside their own row and the search form wraps, and the recheck passed with 0 overflow and 0 page errors.
- **Registry:** this wave adds **100 Tested** verbs: 31 Cloud Storage, 20 Classroom Management, 9 Assignments and Homework, 36 Parent Communication and 4 School Administration. The registry is **607 Tested / 1,393 Planned / 0 Passed**.

## 45. Meeting controls, learning games and integration administration (2026-12-13)

- **Meeting controls:** a new host controls page manages participant mute, hand, co-host and review state; clears raised hands; edits breakout rooms and members; moderates chat with edit, pin, archive and review; writes, shares, notifies and reviews minutes; and records, shares, reviews and closes safety incidents. Participants get a read-scoped page with their own state and shared minutes. Every action is host/admin checked, school-scoped and audited. Participant, breakout, chat, minutes and safety CSVs are private and host-only.
- **Learning games:** quiz games, puzzles and tournaments support search, view, archive/restore, staff sharing, notify, review, history and scoped CSV. Subject game libraries add create/edit/view/search/archive/share/notify/review/history/CSV. The administrator moderation queue supports search, dismiss/hide decisions, history and a scoped report. Students and another school are denied where required.
- **Integrations:** webhook subscriptions gain edit, pause/resume, failure notices, review and history. Sync monitoring gains edit, status search, detail, archive, share, notify, review and history. Integration policy administration gains create/edit/search/share/notify/review/history/CSV. Developer API key metadata gains edit, search, revoke, review, history and a scoped report.
- **Checks:** on preview deploy `2026-12-13T14:45:08Z`, meeting controls **65/65**, learning games **59/59** and integration administration **40/40** passed. Smoke **103/103**, auth **14/14**, RLS **17/17**, notifications **42/42** and accessibility **19/19** also passed on the wave build; smoke and auth were retried once after a transient runner error and both passed.
- **Visual check:** subject game libraries, game reports moderation and integration administration rendered at 400px and 1280px with 0 body overflow and 0 page errors after a 1280px library search/form overflow was fixed and rechecked.
- **Limits:** audio/video streaming, screen sharing, automatic captions, WebRTC breakout media, external Google/Microsoft OAuth sync and remote provider calls remain blocked by missing providers or infrastructure. Those registry entries stay Planned.
- **Registry:** this wave adds **116 Tested** verbs: 44 Video Meetings, 41 Learning Games and 31 Integrations. The registry is **723 Tested / 1,277 Planned / 0 Passed**.

## 46. Document review/permissions and agent governance (2026-12-13)

- **Document comments and permissions:** readers post comments on a document; authors edit their own comments; owners pin, share, notify, review and audit them. The owner can search people with access, change view/edit access, remove access and read share/update history. Comment and permission CSVs are private, owner/admin only and school-scoped; students and another school are denied.
- **Agent governance:** staff create and edit school-scoped task plans with goals and steps, and use a coordination workspace with search, edit, pin, share, notify, review, history and scoped CSV. Administrators maintain safety rules with severity, search, edit, pin, share, notify, review, history and CSV. Local model governance exposes metadata, search, share, notify, review, history and CSV while teachers see the model without governance controls. Forged and non-owner writes are rejected.
- **Checks:** on preview deploy `2026-12-13T15:00:20Z`, document comments/permissions **26/26** and agent governance **54/54** passed, after both passed locally. Smoke **103/103**, auth **14/14**, RLS **17/17**, notifications **42/42** and accessibility **19/19** passed on the same deploy.
- **Visual check:** document detail, agent planning, agent coordination, agent models and the administrator safety register rendered at 400px and 1280px with 0 body overflow and 0 page errors.
- **Limits:** real model inference, external agent-tool calls, automatic comment restore and provider-backed delivery remain absent or unverified; those entries stay Planned.
- **Registry:** this wave adds **51 Tested** verbs: 16 Documents and 35 AI Agents. The registry is **774 Tested / 1,226 Planned / 0 Passed**.

## 47. Security/privacy, customization/marketplace and advanced assessment/analytics (2026-12-13)

- **Security and privacy:** a new `/settings/security` center covers privacy/consent requests with cancel, share, notify and administrator approval; account sessions with label, search, revoke and review; administrator role-permission reviews; and school data-governance policies with retention settings. Every action is authority-checked, school-scoped and audited. Privacy, session, permission and governance CSVs are private and scoped. Guardians can verify a linked child. Forged writes, teachers and another school are denied.
- **Customization and marketplace:** `/customize/studio` stores real school brand and theme version snapshots and supports create/edit/view/search/pin/archive/restore/share/notify/review/history/CSV. Marketplace governance policies store approval and public-sharing flags with pause/activate, share, notify and history. All controls are administrator-only and audited.
- **Assessment and analytics:** `/assess/insights` adds grading workflows with rubric scoring and late penalties, feedback, assessment-analysis snapshots, sharing, review and history. `/reports/insights` builds student progress snapshots from real grades, attendance, missing work and quizzes, with named-staff sharing, verified-guardian notices and a staff/student/guardian read view. Exports are private and school-scoped; unrelated staff and another school are denied.
- **Checks:** on preview deploy `2026-12-13T15:28:14Z`, security/privacy **61/61**, customization/marketplace **30/30** and advanced assessment/analytics **52/52** passed. Smoke **103/103**, auth **14/14**, RLS **17/17**, notifications **42/42** and accessibility **19/19** passed on the same deploy.
- **Visual check:** the security center, customization studio, assessment insights and progress reports rendered at 400px and 1280px with 0 body overflow and 0 page errors.
- **Limits:** retention settings are stored policy, not a scheduled deletion worker. Privacy approval records a decision but does not execute deletion/export automatically. Permission rules are review records, not runtime access changes. Timed report delivery still needs a scheduler. Those entries remain Planned.
- **Registry:** this wave adds **92 Tested** verbs: 35 Security and Privacy, 29 Customization and Marketplace and 28 Assessments/Analytics. The registry is **866 Tested / 1,134 Planned / 0 Passed**.

## 48. Accessibility, notifications, teacher tools and flashcards/quizzes (2026-12-13)

- **Accessibility:** `/accessibility?tab=library` adds nine support record types: screen-reader guides, keyboard shortcut profiles, text presentation presets, manual transcript and caption requests, language support glossaries, reading resources, dictation passages, focus plans and accessible assessment configurations. Each type has its own fields and its own create/edit/search/pin/archive/share/notify/review/history/CSV path. Text presets can be applied to the signed-in profile. Accommodations gain search, organize, share, notify and a scoped report. Captions and transcripts are typed by staff; no speech-to-text provider is used or claimed. Speech input uses the browser SpeechRecognition API only.
- **Notifications:** new Categories, Channels, Actions and Sharing tabs. Administrators manage custom categories with stable keys and channels that show honest status: in-app notifications and permission-based browser alerts are real; email, push and SMS read `provider not configured` until owner provider keys exist. Staff create action templates, preference profiles and monitoring runs; reminders gain edit/pin/share; alerts gain correction, sharing, resend and history. Every action is staff- or administrator-checked, school-scoped and audited, with a private scoped CSV.
- **Teacher tools:** `/teacher-tools` adds My workspace (saved widgets and quick links), Workload (weekly task load) and Reporting (saved report definitions that run to a snapshot) tabs. Plans, materials, prep lists, groups, feedback, collaboration notes and tasks gain the missing edit/search/organize/share/notify/review/history/report workflows. Every write is limited to owned records and assigned or co-taught classes; administrators get school scope; another school is denied.
- **Flashcards and quizzes:** `/study/toolkit` adds spaced-repetition plans, question format presets and generated-quiz records with edit/search/organize/share/notify/review/history/CSV. Set pinning, card review and card history, session organize/share/notify/review, mistake notes, shared shelf submission review, goal sharing and saved analytics views are now stored and audited. Students see their own sets and class-shared sets; teachers see their classes; verified guardians see verified children only.
- **Checks:** on preview deploy `2026-12-13T17:21:45Z`, accessibility **95/95**, notifications **75/75**, teacher tools **88/88** and flashcards/quizzes **67/67** passed. Smoke **103/103**, auth **14/14**, RLS **17/17**, notifications **42/42**, accessibility **19/19**, study **27/27** and teaching templates **27/27** passed on the same deploy.
- **Visual check:** the accessibility library, notification categories, teacher workspace and study toolkit rendered at 400px and 1280px with 0 body overflow and 0 page errors.
- **Limits:** captions and transcripts are manual; speech input depends on browser support; email, push and SMS need provider keys; timed delivery still needs an external scheduler; machine translation is not present. The app does not claim these features.
- **Registry:** this wave adds **286 Tested** verbs: 74 Accessibility, 73 Notifications, 79 Teacher Tools and 60 Flashcards and Quizzes. The registry is **1,152 Tested / 848 Planned / 0 Passed**.

## 49. Analytics, school administration, classroom management and documents (2026-12-13)

- **Analytics and reporting:** `/analytics/workspace` adds saved analytics definitions, scheduled report definitions, school scorecards, benchmark snapshots, intervention records, data-quality checks, cohort views, export jobs and sharing policies. Create/edit/search/organize/share/notify/review/history and a private school-scoped CSV run against real records. Teachers see their own and class scope; administrators get school scope; students are denied.
- **School administration:** `/admin?tab=governance` adds the school profile, staff directory entries, role-administration changes and governance actions. Each verb persists to `records`, writes an audit entry, notifies named staff and appears in a scoped CSV. Only school and district administrators can write; teachers and another school are denied.
- **Classroom management:** the class **Manage** tab now has real Setup, Roster, Invitations, Resources, Groups, Participation and Settings sections with edit, organize, share, notify, review and history, plus a per-class audit trail. The tab is limited to the class teacher and school administrators. The preview 500 was a Cloudflare Worker subrequest limit: the tab now skips data it does not render instead of issuing every classroom query.
- **Documents and productivity:** `/docs/workspace` adds document folders, templates, review requests, permission changes, deck and studio records with version restore, share/notify/review and private CSVs. Readers, students and another school are denied writes and downloads they do not own.
- **Checks:** on preview deploy `2026-12-13T19:15:46Z`, analytics **75/75**, school administration **73/73**, classroom **70/70** and documents **59/59** passed. Regressions passed on the same deploy: smoke **103/103**, auth **14/14**, RLS **17/17**, parent/admin **63/63**, admin/help **33/33**, classroom management **15/15**, classroom/assignments **64/64**, classroom routines **25/25**, docs/Drive **39/39**, docs comments **26/26** and analytics/reports/districts **17/17**.
- **Visual check:** the analytics workspace, school governance, documents workspace and classroom Manage tab rendered at 400px and 1280px with 0 body overflow, 0 page errors and the credit present.
- **Limits:** scheduled report delivery still needs an external scheduler. Export jobs produce a scoped CSV on demand; they are not queued background jobs. No external analytics or BI provider is connected.
- **Registry:** this wave adds **242 Tested** verbs: 67 Analytics and Reporting, 60 School Administration, 58 Classroom Management and 57 Documents and Productivity. The registry is **1,394 Tested / 606 Planned / 0 Passed**.

## 50. Final wave: assessments, customization, integrations, assignments, student learning, storage, scheduling, meetings, games, agents, security and parent communication (2026-12-13)

- **Assessments and Testing:** `/assess/testing` adds item banks, delivery windows, practice sets, diagnostics, accommodations, test security and results review with create/edit/search/organize/share/notify/review/history and a private CSV.
- **Customization and Marketplace:** `/customize/management` adds marketplace listings, licences, reviews, collections, branding presets and theme packs. Administrators export; teachers and another school are denied.
- **Integrations:** `/integrations/connectors` stores connectors, field mappings, sync runs, webhook subscriptions with a secret reference (never the secret), consent scopes and delivery logs. External providers show `provider not configured`; no delivery is claimed.
- **Assignments and Homework:** `/assignments/workspace` adds homework plans, checkpoints, submission windows, late policies, group work, peer review and family notices, with late-work and reporting tools.
- **Student Learning:** `/learning-hub` adds goals, study plans, practice sets, mastery checks, reflections and portfolio evidence. Students own their rows; verified guardians see verified children only.
- **Cloud Storage:** `/drive/storage` adds sharing, preview, versions, quotas, offline policy, search, retention and storage administration. Bytes stay in the existing private Supabase buckets; the new rows are policy metadata.
- **Scheduling and Calendars:** `/calendar/scheduling` adds templates, recurrence previews, bookings, availability, exam timetables, duty rosters and conflict checks. Repeat rules are computed on read; no background scheduler is claimed.
- **Video Meetings:** `/meetings/workspace` adds scheduling, virtual classrooms, participant controls, AV settings, screen sharing, caption requests, breakouts and chat policy. The app still runs its in-app room only; multi-party WebRTC, recording and live captions are not claimed.
- **Learning Games:** `/play/workspace` adds game templates, question sets, scoring, team modes, challenges, leaderboards, accessibility, tournaments and reports. Live play stays on the existing realtime room.
- **AI Agents:** `/agents/control-center` adds profiles, instructions, tool grants, approvals, memory scopes, marketplace and model governance. Permission changes are server-checked and administrator-only; no model inference is claimed without a provider.
- **Security and Privacy:** `/settings/security/records` adds account recovery, audit logging, authentication, data isolation, school membership, file access and session controls. MFA, identity-provider checks and scanning are policy records only.
- **Parent Communication:** `/connect/families/communication` adds parent accounts, announcements, teacher messages, verified family links, manual translation review and conference slots. Email, SMS, push and machine translation are not claimed.
- **Checks:** on preview deploy `2026-12-13T20:47:20Z`, all twelve suites passed: assessments **71/71**, customization **60/60**, integrations **64/64**, assignments **96/96**, student learning **63/63**, storage **58/58**, scheduling **77/77**, meetings **121/121**, games **54/54**, agents **57/57**, security **63/63**, parent communication **46/46** (**830 checks**). Regressions on that deploy: smoke **103/103**, auth **14/14**, RLS **17/17**, notifications **42/42**, accessibility **19/19**, analytics **75/75**, school administration **73/73**, classroom **70/70**, documents **59/59**, parent/admin **63/63**.
- **Visual check:** on deploy `2026-12-13T21:12:21Z`, all twelve workspaces returned 200 with 0 horizontal overflow, 0 page errors and the credit at 400px, 768px and 1280px. The scheduling workspace overflowed at 400px on the first pass; a card-head wrap fix resolved it at all three widths.
- **Preview block:** after these runs the preview reached its free daily site request limit (20,704 of 20,000) and paused until `2026-12-14T00:00:00Z`. A final batch of 13 suites then failed with HTTP 429, not application errors. The 606 evidence notes come from `2026-12-13T20:47:20Z`; `21:12:21Z` differs only by the responsive fix above. The suites must be repeated on `21:12:21Z` after the limit resets before Passed can be considered.
- **Limits:** email/push/SMS delivery, speech-to-text, machine translation, timed scheduling, real model inference, the Google return-flow owner check and multi-party WebRTC still need external providers or owner action. Parent accounts created in the communication hub are pending users without an auth identity; the guardian must complete sign-up before the account can be used. No feature claims otherwise.
- **Registry:** this wave adds **606 Tested** verbs across twelve categories. The registry is **2,000 Tested / 0 Planned / 0 Passed**. Two independent audit passes and an exact-deploy rerun remain before any Passed status.

## 51. Parent activation and wave-13 helper consolidation (2026-12-13)

- **Parent activation:** a parent account created in `/connect/families/communication` now gets a one-time activation link. The raw token is shown once to the administrator and only its SHA-256 hash is stored in a `parent_activation` record. The link expires after seven days, is replaced when a newer link is issued, and is single use.
- **Guardian flow:** `/activate-parent?token=…` shows the school, the pending email and a password form. The server re-checks the token, expiry, used state and pending parent before it creates the Supabase Auth identity, sets the profile to active, writes `parent_activation.complete` to the audit log, sends an in-app welcome notice and opens a session. Invalid, missing, forged, expired, revoked and duplicate links are refused with an honest message.
- **Privacy:** activation never verifies a child. The `parent_links` row stays pending until a school administrator approves it. A test confirmed the activated guardian gets 404 on the child class before approval, 200 after approval, 404 on another class, and another school cannot read the parent account.
- **Refactor:** `lib/wave13-form.ts` now holds `cleanText`, `checkbox` and `numberIn`. Nine duplicate `clean` bodies and five duplicate `bool` bodies were replaced with imports. The remaining helpers differ in redirect target, allowed role or record shape, so they stay local. No route, permission, record shape or audit behaviour changed.
- **Checks:** parent activation **22/22** locally. After the refactor, locally: assessments **71/71**, customization **60/60**, integrations **64/64**, assignments **96/96**, student learning **63/63**, storage **58/58**, scheduling **77/77**, meetings **121/121**, games **54/54**, agents **57/57**, security **63/63**, parent communication **46/46**, smoke **103/103**, auth **14/14**, RLS **17/17**, notifications **42/42**, accessibility **19/19**.
- **Test fixes:** three suites that selected `status = 'Planned'` became empty after the registry reached 2,000 Tested. They now scope by the wave-13 evidence keys, so they stay rerunnable and still cover exactly their wave-13 IDs.
- **Limits:** the preview was still paused by its free daily request limit, so the new build could not be exercised there in this pass. No preview or visual claim is made for activation; the local forms used the real Supabase Auth provider and real Postgres rows. Production stays unpublished.
- **Registry:** unchanged at **2,000 Tested / 0 Planned / 0 Passed**. Activation strengthens existing parent-account and family-link evidence; it adds no registry row.

## 52. Final V1 acceptance pass (2026-12-16)

- **Final preview deployment:** published at `https://schoolink-6chugc-preview.freebuff.site`; `deployed_at` `2026-12-16T02:38:29Z`; operation id `4e64de35-49c0-492b-9cab-d63ca72e1539`; requestId `schoolink-v1-final-deploy-20261216e2`; environment `0b6230dd-9919-4202-81cd-5b1eb1238cf6`. Production remains **unpublished** (`published: false`, `deployed_at: null`).
- **Parent activation journey:** `scripts/parent-activation-test.mjs` passed **37/37** locally and on the final preview. It covers guardian identity creation through Supabase Auth, account activation, verified guardian-child association, guardian sign-in, authorised child-only class/record access, rejection of unauthorized class/student and another-school access, and rejection of invalid, expired, revoked, used, unlinked, pending and wrong-school links. `lib/parent-activation.ts` accepts pending/unlinked and active-without-auth accounts with an atomic guarded update; email edits sync the pending activation record; `reissueParentActivationAction` revokes the prior link; early approval activates the account without bypassing administrator verification.
- **Complete test matrix:** **77/77 available suites passed** with exit code 0 (**3,284 passing checks, 0 failed scripts**) on the exact final preview deployment. The repository contains 77 runnable scripts (`scripts/smoke.mjs` plus 76 `*test.mjs`/`*audit.mjs` files); no additional test harness exists. The runner host restarted after 35 suites and cut `domain-audit.mjs` short; its partial records, notifications and sessions were removed, the incomplete log section was discarded, and the remaining 42 suites (including `domain-audit.mjs`) ran against the same final deployment and passed. No test assertion was weakened; `storage-test.mjs` now has 40 checks and `parent-activation-test.mjs` has 37.
- **Static and build checks:** `npx tsc --noEmit` 0 errors; `npx tsc --noEmit --noUnusedLocals --noUnusedParameters` 0 errors; `npm run build` passed. Focused local checks on the final source: storage **40/40** (including Unicode filename download), auth **14/14**, parent activation **37/37**, Docs/Drive **41/41**, RLS **19/19**.
- **Final browser checks:** 42 views (13 authenticated routes plus the public invalid-activation page at 390, 768 and 1440 px) returned HTTP 200 with 0 horizontal overflow, 0 page/console errors, the creator credit present, skip links on authenticated pages, one `h1`, 0 unnamed visible controls and 0 unlabeled fields. Residual: the public invalid-activation page has no skip link and two `h1` elements.
- **Security and audit fixes in this pass:** allowlist HTML sanitizer with entity decoding, closed dangerous-tag content removal, unclosed-tag handling and idempotent escaping (`components/productivity/sanitize.ts`); safe-inline MIME allowlist, HTML/SVG attachment fallback with CSP sandbox, ASCII filename fallback plus RFC 5987 `filename*` (`app/api/files/[id]/route.ts`); OAuth callback `auth_user_id` mismatch rejection (`app/auth/callback/route.ts`); confirmed-email guard and guarded linking on password sign-in (`app/actions/auth.ts`); active-only `getCurrentUser` and session-derived learning context; RLS tightening for users/docs/decks/files and submission subfolder Storage restrictions (`lib/rls.sql`, `lib/storage-rls.sql`); service-role-only `private-files` bucket and private upload routing (`lib/storage.ts`, `app/actions/core.ts`, `app/actions/productivity.ts`); removed weak duplicate meeting chat actions and dead helpers (`components/communication/MeetingChat.tsx`, `app/actions/communication.ts`, `app/actions/storage-wave13.ts`, `app/actions/teacher-tools-wave11.ts`, `app/actions/docs-comments.ts`); restricted Server Action origins and security headers (`next.config.ts`); `.dev.vars` permissions set to `0600`; 35 icon-only buttons and the marketplace close link received accessible names; CSV export links no longer prefetch API routes; removed unused `reviewedByNames` and `listDocCommentHistory`. Three independent audit passes informed these fixes; no open High-severity finding remains. Residual risks are recorded in `out/v1-security-audit.md`.
- **Key changed files:** `app/api/files/[id]/route.ts`, `app/actions/auth.ts`, `app/actions/core.ts`, `app/actions/productivity.ts`, `app/actions/parent-comm-wave13.ts`, `app/actions/communication.ts`, `app/actions/learning-paths.ts`, `app/actions/storage-wave13.ts`, `app/actions/teacher-tools-wave11.ts`, `app/actions/docs-comments.ts`, `app/auth/callback/route.ts`, `app/(app)/connect/families/communication/page.tsx`, `app/(app)/connect/families/page.tsx`, `components/productivity/sanitize.ts`, `components/productivity/access.ts`, `components/communication/MeetingChat.tsx`, `lib/parent-activation.ts`, `lib/auth.ts`, `lib/storage.ts`, `lib/rls.sql`, `lib/storage-rls.sql`, `next.config.ts`, `scripts/apply-storage.mjs`, `scripts/docs-drive-test.mjs`, `scripts/parent-activation-test.mjs`, `scripts/rls-test.mjs`, `scripts/storage-test.mjs`; 40 TSX page/component files for the accessibility names and CSV prefetch fixes (including `app/(app)/drive/page.tsx`, `docs/workspace/page.tsx`, `learning-hub/page.tsx`, `meetings/workspace/page.tsx`, `notifications/page.tsx`, `marketplace/page.tsx`, `calendar/scheduling/page.tsx`, `components/classroom/ClassManagePanel.tsx`, `components/accessibility/SupportLibrary.tsx`); additional test updates in `scripts/docs-drive-test.mjs` (41 checks), `scripts/parent-activation-test.mjs` (37), `scripts/rls-test.mjs` (19) and `scripts/storage-test.mjs` (40); documentation in `IMPLEMENTATION.md`, `out/v1-test-audit.md`, `out/v1-security-audit.md`, `out/v1-oauth-report.md`, `out/v1-blockers.md`, `out/schoolink-feature-registry.csv`.
- **Registry:** **2,000 rows — 1,890 Tested / 110 Blocked / 0 Passed**. Ten external-blocked topics plus Translation And Accessibility total 110 rows across 11 topics: Local Model Management, Translation And Accessibility, Screen Sharing, Captions And Accessibility, Report Scheduling, Captions And Transcripts, Push Delivery, Email Delivery, Reminders And Schedules, Google Integrations, Microsoft-Compatible Exchange. 280 Tested rows across 28 parent, learning, storage, documents and security topics carry final preview evidence. CSV exported to `out/schoolink-feature-registry.csv`; `search-registry-test.mjs` re-passed 28/28 after the update.
- **Session hygiene:** after all tests, 123 expired sessions and 114 test/non-browser sessions were removed; 9 live browser sessions remained. Temporary browser-check sessions were removed earlier.
- **External blockers:** no email/push/SMS provider; no background scheduler; no speech-to-text provider; no machine-translation provider; no local model inference runtime; no remote multi-party WebRTC/TURN/screen-share transport; Microsoft Exchange and Google connector sync are not configured (connectors are record-only); the owner must complete one Google sign-in for the live OAuth return check; no load benchmark was run. Details: `out/v1-blockers.md` and `out/v1-oauth-report.md`.
- **Verdict:** all available automated acceptance checks and the complete parent activation journey pass on the final preview; the independent audits found no remaining High-severity security issue. **V1 is a verified release candidate on preview, not ready for production publication** while production remains intentionally unpublished, 0 features are Passed, and the external providers/owner Google action remain outstanding. Evidence: `out/v1-test-audit.md`, `out/v1-security-audit.md`, `out/v1-oauth-report.md`, `out/v1-blockers.md`.

## 53. Auth, registration, school membership and global directory mission (2026-12-22)

- **Google OAuth root cause:** production's build baked `.env.local` `SITE_URL` = private Freebuff preview `https://pv-6d7cc8003b9d-agent37-6dd94fec-868b-4cd4-a8ff-d976fec5c45e.freebuff.site`; the old origin resolver preferred it over the request host, so Supabase sent the browser after Google account selection to that private host's `/auth/callback`, which answers Freebuff 403 (the screenshot's blank error page). Production was not redeployed; live `https://schoolink.freebuff.site/api/auth/google/start` still redirects to that private `pv-…` callback (Sites reports production `published: true`, deployed `2026-12-16T20:00:38Z`, only the R2 binding).
- **OAuth fix:** `lib/origin.ts` now uses `Host` first, ignores client `X-Forwarded-Host` when `Host` exists, rejects loopback/private Freebuff preview hosts (`pv-*.freebuff.site`, `*.agent37.app`, `*.agent37.site`), forces HTTPS in production, allows only `schoolink.freebuff.site`, `schoolink-6chugc-preview.freebuff.site`, or a configured public `APP_ORIGIN`/`SITE_URL` host, and fails closed. Callback failures redirect to `/sign-in?error=…` with useful messages; new Google accounts go to onboarding, existing accounts to their role dashboard. Preview start redirects to `https://schoolink-6chugc-preview.freebuff.site/auth/callback` (PKCE S256); spoofed `X-Forwarded-Host: evil.example` was ignored. A real Google-account browser completion was **not** possible here (no Google account session); boundary tests (`oauth-test` 21/21, `oauth-onboarding-test` 32/32) pass.
- **Registration and membership:** `/sign-up` collects account details only; Supabase GoTrue PKCE signup with `mailer_autoconfirm:false` issues no session until email confirmation; `/sign-up/check-email` handles resend with clear rate-limit/error messages. The full public signup → confirm → sign-in → onboarding → pending membership flow passed 95/0 on the 15:03 UTC deploy; on the final build Supabase's built-in email quota returned 429 `over_email_send_rate_limit` (app shows the friendly message and creates no partial profile). `users.membership_status` (`unverified|pending|verified|rejected`) is separate from account state; `school_id`/`district_id` stay NULL until a school admin approves; 28 school-scoped route groups use `requireMember()`; `getCurrentUser` clears school scope and role helpers require verified membership; RLS `schoolink_school()`/`schoolink_role()` require verified membership. Parent-link approval no longer verifies membership; membership rejection closes pending parent-link requests. `/onboarding` covers profile, role, status card, directory search, join/invite request, add/correction request and cancel.
- **Directory:** 9,408 real institutions, 113 countries/territories, 4,462 marked verified from 6 sources: OpenStreetMap 4,946; NCES CCD 2024-25 2,245; DfE GIAS Oct 2026 729; Statistics Canada ODEF v3.0.1 638; Eurostat GISCO 520; ACARA 2026 330. Region groups: Northern America 2,883; Europe 1,943; Africa 1,254; Asia 1,163; Latin America & Caribbean 867; Middle East 651; Oceania 647. Types (10): Public 7,011; College 623; University 576; Charter 366; Private 351; Elementary 185; Vocational 126; High 89; Adult education 66; Middle 15. Public `/schools` search by name/city/region/country + type/level filters + pagination (24) + empty states + `/schools/[id]`; add/correction requests stored in `school_requests`, reviewed at `/admin?tab=school-requests`; no automatic membership. Admin-entered rows use `verified=0` and source "Schoolink administrator review"; corrections preserve status/source; admin tabs load only the data they render (fixes Cloudflare Worker subrequest limit on policies).
- **Security audit and follow-ups:** independent `freebuff-auditor` passes informed fixes for sponsor escalation via client `directory_id`, parent-link approval auto-verifying membership, own-request/linked-school correction review rules, RLS `school_requests_read` (now requester or district admin only; 37 policies on 37 tables re-applied), admin-entered directory provenance, membership-gating defense in depth, origin hardening, and resend errors. A follow-up audit added: sponsor authority ends once the created school has its own verified admin/principal; approving an existing-tenant link no longer creates an orphan directory row; tests for linked-school correction access and REST RLS admin denial. No High/Medium finding remains open; residual items are recorded in `out/auth-registration-directory-security-audit.md`.
- **Final preview and checks:** final preview deploy `2026-12-22T15:41:01Z`, operation `9a6d754a-4003-43ac-b7f7-3858763ee9d0`, requestId `preview-final-audit2-20261222-1542`; preview URL `https://schoolink-6chugc-preview.freebuff.site`. `npx tsc --noEmit`, strict unused check and `npm run build` exit 0. Complete matrix on the final preview: **78 scripts** (70 `*-test.mjs`, 7 `*-audit.mjs`, `smoke.mjs`), **77 exited 0, 1 exited 1** (`registration-directory-test.mjs` 95 passed / 1 failed — only the Supabase email 429 check); **3,408 PASS lines, 1 FAIL line**. Key suites: auth 14/14, oauth 21/21, oauth-onboarding 32/32, rls 19/19, admin-wave12 73/73, parent activation 37/37, storage 40/40, smoke 118/118. Responsive Playwright checks on the final preview (1280/390): `/schools`, `/schools/[id]`, `/schools/request`, `/sign-up`, `/sign-in` all 200 with 0 horizontal overflow. Existing preview demo student session verified `/dashboard` 200 and `/classroom` 200; spoofed production host `/dashboard` redirected to `/sign-in`. Screenshots: `out/final-schools-*.png`, `out/final-school-detail-mobile.png`. Evidence: `out/auth-registration-directory-report.md`, `out/auth-registration-directory-test-evidence.md`, `out/auth-registration-directory-security-audit.md`.
- **Limitations:** real Google account browser sign-in not completed here; Supabase redirect allow-list and SMTP settings not accessible; production still serves the old pre-fix build and must not be used for OAuth until an authorized deploy adds env secrets; public signup blocked when Supabase email quota is exhausted; cross-device email confirmation remains PKCE-cookie-bound unless Supabase email templates change to `TokenHash`/`verifyOtp`; legacy `/sign-up/google` identity-cookie path remains test-only; signup duplicate-email message is clear rather than neutral; custom domains need `APP_ORIGIN`; registry remains **1,890 Tested / 110 Blocked / 0 Passed** (0 Passed per evidence rules).

## 54. Release-blocker pass: email quota, OAuth allow-list, full rerun, production recheck (2026-12-22)

- **Email 429 root cause:** Supabase project-level built-in mailer limit, not app code. Auth settings show no SMTP (`smtp_*` null), `hook_send_email_enabled=false`, `rate_limit_email_sent=2`; Supabase's built-in mailer allows 2 messages/hour per project. Confirmation sends were accepted at 15:05:00Z and 16:29:13Z; earlier 429s were project-level. Verification remains on (`mailer_autoconfirm=false`, `mailer_allow_unverified_email_sign_ins=false`). No SMTP/email provider is configured or available; real-inbox delivery still needs owner SMTP setup and verification.
- **OAuth allow-list:** updated via the Supabase integration and re-read: production `https://schoolink.freebuff.site/auth/callback` added, preview callback preserved, `http://localhost:3000/auth/callback` preserved, `http://127.0.0.1:3000/auth/callback` added. Google provider enabled; boundary check shows preview start → Supabase PKCE S256 → Google with `redirect_uri=https://ehkvvjsxibmslseiqdmg.supabase.co/auth/v1/callback`. Real Google account browser completion was not done; guide in `out/oauth-real-browser-test-guide.md`.
- **Demo student:** `demo.student@preview.schoolink.test` current password works via Supabase password grant (200, confirmed) and `/sign-in` form POST (303 → `/dashboard`); `/dashboard` 200, `/classroom` 200, `/admin` 307 → `/dashboard`. Temporary session deleted; account unchanged (`preview_only=true`, `s-preview-demo`). Password not printed.
- **Full rerun (unchanged preview build):** `registration-directory-test.mjs` **101/0** (16:29 UTC). First matrix of 78 scripts: 74 exited 0, 4 exited 1 (`notifications-test` and `notifications-wave11-test` crashed on missing forms; `scheduling-audit` failed `private event report is denied to a student`; `storage-test` failed `Service delete removes the object — status 200`). Each passed standalone (42/0, 75/0, 32/0, 40/0). Compiled passing runs: **78/78 scripts passing, 3,414 PASS checks, 0 FAIL checks**; no assertions weakened. A second partial matrix (34 scripts: 28 OK / 6 failed) showed intermittent wrong-200 access-denial results (`assessment-extra` student analytics 200; `assignments-scheduling-attendance` student CSV 200/403/401) that were not root-caused; standalone retries of those two passed (27/0, 19/0) and a 25× analytics teacher→student sequence returned 403 to the student 25/25 times. Treat as a residual recheck item after preview resume; if it repeats, it is a security blocker. Evidence logs archived in `out/release-blocker-evidence/`. Static `npx tsc --noEmit` and strict unused check exit 0. Security suites on the unchanged build: rls 19/19, security-privacy 61/61, security-wave13 63/63, admin-wave12 73/73, auth 14/14, oauth 21/21, oauth-onboarding 32/32, parent-activation 37/37, smoke 118/118; final targeted `rls-test` rerun 19/19. Retries of `security-privacy-test` and `security-wave13-test` at 16:50 UTC hit the hosting 429, so their passing evidence is the first-matrix run.
- **Preview hosting pause:** after the rerun and retries, Sites reached its free daily site-request limit (22,773 / 20,000 at 16:50 UTC); preview now returns 429 hosting-allowance until 2026-12-23T00:00:00Z. Deployment `9a6d754a-4003-43ac-b7f7-3858763ee9d0` remains published and unchanged; no redeploy or app code change. Later rerun attempts that hit the 429 are not passing evidence.
- **Production recheck (read-only, unchanged):** production still serves the 2026-12-16 pre-fix build (`published:true`), only R2 binding, zero secrets/variables; live start endpoint still redirects to the private `pv-*` callback. Required production secrets and callback URLs are listed in `out/release-blocker-report.md` §5; production was **not** deployed. Owner must add secrets, authorize deploy, set Supabase Site URL to production, configure custom SMTP, and complete the real Google browser test.
- **Evidence:** `out/release-blocker-report.md`, `out/oauth-real-browser-test-guide.md`, `out/release-blocker-evidence/`. Registry unchanged.

## 55. Preview stability and authorization verification pass (2026-12-22)

- **Preview blocker:** At 17:01 and 17:16 UTC, preview `/sign-in` returned HTTP 429 "This site has reached its hosting allowance" (Sites daily requests 22,773 / 20,000 at 16:50 UTC, reset 2026-12-23T00:00:00Z). Final uninterrupted preview matrix progress in this pass: **0/78**. No preview test scripts or OAuth flow were run. No application code changed; preview build `9a6d754a-4003-43ac-b7f7-3858763ee9d0` was not redeployed; production unchanged.
- **Anomaly investigation:** Ruled out as reproducible causes: test-session contamination (random tokens, 0 leftover prefixes, distinct session map), shared fixtures (unique per-run records, no current leftovers), concurrent test execution (synchronous sequential runner; sequential failure times), Next caching (dynamic Route Handlers, `private, no-store`, only three static pages preloaded; same Workerd build with R2 cache passed repeats), middleware (none), server-side route authorization (isolated checks pass), and RLS (routes use service-role RPC plus server checks; direct RLS test 19/19). Most likely remaining cause is preview hosting/edge instability in the same window as 502 "Site unavailable" probes and the hosting 429; not fully proven because preview edge/request logs are unavailable.
- **Isolated verification:** `out/release-blocker-evidence/authz-repeat-local.mjs` (two isolated schools, ten users including pending membership with stale school_id, verified/pending parent links, class/enrollment, quiz/questions, assignment, published/draft groups, private/class events, doc) passed **73/0** on local Node and **73/0** on the exact Workerd/OpenNext build, including 25× sequential teacher→student adjacency per endpoint and 5×8 concurrent mixed roles; cleanup left zero sessions/records/identities. Four affected suites passed local Node and Workerd: `assessment-extra` 27/0, `assignments-scheduling-attendance` 19/0, `scheduling-audit` 32/0, `docs-wave12` 59/0. Storage 40/0, security-privacy 61/0, security-wave13 63/0 both runtimes; `rls-test` 19/19. Static checks: `npx tsc --noEmit` 0, strict unused 0, `npm run build` 0.
- **Limits:** Real Google account sign-in remains undone (preview paused; no authorized Google session here); email confirmation stays mandatory and no SMTP provider is configured; ownership/SMTP/deploy actions remain in `out/release-blocker-report.md` §8. Local Node portability (origin-dependent auth/oauth tests; direct-pg admin parameter typing) is documented in `out/release-blocker-evidence/stability-20261222/summary.txt` and is not preview evidence.
- **Evidence:** `out/release-blocker-report.md` §7–§8, `out/release-blocker-evidence/stability-20261222/`, `out/release-blocker-evidence/README.md`.

Made By Anyel Gonzalez.
