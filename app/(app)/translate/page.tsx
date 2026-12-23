import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { TranslateTool } from "@/components/workspace/TranslateTool";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import {
  saveTranslationAction,
  updateTranslationAction,
  shareTranslationAction,
  setTranslationArchivedAction,
} from "@/app/actions/translate-extra";

export const metadata = { title: "Translate" };

type SavedRow = {
  id: string; owner_id: string; title: string; body: string | null; status: string;
  visibility: string; meta: string | null; updated_at: string;
};
type SavedMeta = {
  source_language?: string; target_language?: string; translated_text?: string;
  context?: string; shared_with?: string[]; created_by_name?: string;
};
const LANGS: Record<string, string> = { en: "English", es: "Spanish", fr: "French" };
function langName(code: string | undefined): string {
  return LANGS[code || ""] || code || "—";
}

export default async function TranslatePage({ searchParams }: { searchParams: Promise<{ q?: string; saved?: string; error?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = String(params.q || "").trim().slice(0, 100).toLowerCase();
  const machineAvailable = !!process.env.LIBRETRANSLATE_URL;
  const rows = user.school_id
    ? await all<SavedRow>(
      "SELECT id, owner_id, title, body, status, visibility, meta, updated_at FROM records WHERE app = 'translation_saved' AND school_id = ? ORDER BY updated_at DESC LIMIT 300",
      user.school_id
    )
    : [];
  const saved = rows.flatMap((row) => {
    let meta: SavedMeta = {};
    try { meta = JSON.parse(row.meta || "{}") as SavedMeta; } catch { return []; }
    const shared = Array.isArray(meta.shared_with) && meta.shared_with.includes(user.id);
    if (row.owner_id !== user.id && !(shared && row.status === "active")) return [];
    const searchable = `${row.title} ${row.body || ""} ${meta.translated_text || ""} ${meta.context || ""}`.toLowerCase();
    if (q && !searchable.includes(q)) return [];
    return [{ ...row, meta, shared }];
  });

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Language support"
        title="Translate"
        subtitle="Look up school vocabulary in English, Spanish, and French. Speech playback uses the voices on your device."
        actions={
          <div className="row wrap">
            <a className="btn btn-sm" href="/api/translate/export"><Icon name="download" /> Saved phrase CSV</a>
            <Badge tone={machineAvailable ? "green" : "amber"}>{machineAvailable ? "Machine endpoint configured" : "Glossary mode"}</Badge>
          </div>
        }
      />
      {params.saved ? <div className="mb-2"><Alert tone="success">{params.saved === "created" ? "Translation saved." : params.saved === "updated" ? "Saved translation updated." : params.saved === "shared" ? "Translation shared and the recipient was notified." : params.saved === "archived" ? "Translation archived." : "Translation restored."}</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <div className="grid grid-wide">
        <Card>
          <CardHeader title="Translate school communication" subtitle="Use the glossary for common words and phrases, or the machine endpoint when your deployment has one." />
          <div className="card-body"><TranslateTool machineAvailable={machineAvailable} /></div>
        </Card>
        <div className="stack">
          <Card>
            <CardHeader title="What this tool can do" />
            <div className="card-body stack-sm small">
              <div className="row"><Icon name="check" size={15} /><span>Translate common school words and phrases between English, Spanish, and French.</span></div>
              <div className="row"><Icon name="check" size={15} /><span>Read text aloud with device speech voices.</span></div>
              <div className="row"><Icon name="check" size={15} /><span>Save and share reviewed phrases for later school communication.</span></div>
              <div className="divider" />
              <div className="row"><Icon name="warning" size={15} /><span>Glossary mode does not understand grammar or full sentences.</span></div>
              <div className="row"><Icon name="warning" size={15} /><span>Machine translation is not enabled unless the deployment owner configures a LibreTranslate endpoint.</span></div>
              <div className="row"><Icon name="warning" size={15} /><span>Do not use machine output for emergency or legal communication without human review.</span></div>
            </div>
          </Card>
          <Card>
            <CardHeader title="For official school communication" />
            <div className="card-body small muted">
              <p style={{ marginTop: 0 }}>The meaning of a school message matters. When a family needs a formal translation, a staff member or interpreter should review the final text.</p>
              <p style={{ marginBottom: 0 }}>Saved phrases are private until the owner explicitly shares them with another active member of the same school.</p>
            </div>
          </Card>
        </div>
      </div>

      <div className="grid grid-wide mt-3">
        <div className="stack">
          <Card>
            <CardHeader
              title="Saved school phrases"
              subtitle={`${saved.length} phrase${saved.length === 1 ? "" : "s"} visible to you · ${q ? `matching “${q}”` : "owner and shared phrases"}`}
              action={
                <form action="/translate" className="row" style={{ gap: 6 }}>
                  <input name="q" defaultValue={params.q || ""} placeholder="Search saved phrases" aria-label="Search saved translations" style={{ width: 180 }} />
                  <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
                </form>
              }
            />
            {saved.length ? (
              <div className="list">
                {saved.map((row) => (
                  <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="globe" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row-between wrap" style={{ gap: 6 }}>
                        <div className="title">{row.title}</div>
                        <div className="row wrap" style={{ gap: 4 }}>
                          <Badge tone={row.owner_id === user.id ? "blue" : "purple"}>{row.owner_id === user.id ? "mine" : "shared"}</Badge>
                          <Badge>{row.status === "archived" ? "archived" : `${row.meta.source_language || "?"} → ${row.meta.target_language || "?"}`}</Badge>
                        </div>
                      </div>
                      <div className="sub">{langName(row.meta.source_language)} to {langName(row.meta.target_language)} · updated {formatDateTime(row.updated_at)}</div>
                      <div className="grid grid-2 mt-2" style={{ gap: 10 }}>
                        <div className="small" style={{ background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 8, padding: 9, whiteSpace: "pre-wrap" }}>{row.body || ""}</div>
                        <div className="small" style={{ background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 8, padding: 9, whiteSpace: "pre-wrap" }}>{row.meta.translated_text || ""}</div>
                      </div>
                      {row.meta.context ? <div className="tiny muted mt-1">Context: {row.meta.context}</div> : null}
                      {row.owner_id === user.id ? (
                        <details style={{ marginTop: 8 }}>
                          <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Manage phrase</summary>
                          <form action={updateTranslationAction} className="stack-sm mt-2">
                            <input type="hidden" name="translation_id" value={row.id} />
                            <div className="form-grid">
                              <Field label="Title" htmlFor={`title-${row.id}`}><input id={`title-${row.id}`} name="title" defaultValue={row.title} maxLength={120} required /></Field>
                              <Field label="Context" htmlFor={`context-${row.id}`}><input id={`context-${row.id}`} name="context" defaultValue={row.meta.context || ""} maxLength={600} /></Field>
                            </div>
                            <div className="form-grid">
                              <Field label="From" htmlFor={`from-${row.id}`}>
                                <select id={`from-${row.id}`} name="source_language" defaultValue={row.meta.source_language || "en"}>
                                  {Object.entries(LANGS).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                                </select>
                              </Field>
                              <Field label="To" htmlFor={`to-${row.id}`}>
                                <select id={`to-${row.id}`} name="target_language" defaultValue={row.meta.target_language || "es"}>
                                  {Object.entries(LANGS).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                                </select>
                              </Field>
                            </div>
                            <Field label="Original text" htmlFor={`source-${row.id}`}><textarea id={`source-${row.id}`} name="source_text" rows={3} defaultValue={row.body || ""} maxLength={4000} required /></Field>
                            <Field label="Translated text" htmlFor={`translated-${row.id}`}><textarea id={`translated-${row.id}`} name="translated_text" rows={3} defaultValue={row.meta.translated_text || ""} maxLength={4000} required /></Field>
                            <button className="btn btn-sm" type="submit"><Icon name="save" /> Save changes</button>
                          </form>
                          <form action={shareTranslationAction} className="row wrap mt-2" style={{ gap: 5 }}>
                            <input type="hidden" name="translation_id" value={row.id} />
                            <input name="email" type="email" placeholder="name@school.edu" aria-label={`Share ${row.title}`} required style={{ minWidth: 180 }} />
                            <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                          </form>
                          <form action={setTranslationArchivedAction} className="mt-2">
                            <input type="hidden" name="translation_id" value={row.id} />
                            <input type="hidden" name="archive" value={row.status === "archived" ? "0" : "1"} />
                            <button className="btn btn-sm btn-ghost" type="submit">{row.status === "archived" ? "Restore phrase" : "Archive phrase"}</button>
                          </form>
                        </details>
                      ) : <div className="tiny muted mt-1">Read-only shared phrase. Only the owner can edit or archive it.</div>}
                    </div>
                  </div>
                ))}
              </div>
            ) : <div className="card-body"><Empty icon="globe" title={q ? "No matching saved phrases" : "No saved phrases yet"} message={q ? "Try another word from the original text, translation, title or context." : "Save a reviewed school phrase from the form."} /></div>}
          </Card>
        </div>

        <Card>
          <CardHeader title="Save a reviewed phrase" subtitle="Store the original and translated text for later school communication." />
          <form action={saveTranslationAction}>
            <div className="card-body stack-sm">
              <Field label="Title" htmlFor="saved-title" required><input id="saved-title" name="title" maxLength={120} placeholder="e.g. Absence note for families" required /></Field>
              <div className="form-grid">
                <Field label="From" htmlFor="saved-from">
                  <select id="saved-from" name="source_language" defaultValue="en">
                    {Object.entries(LANGS).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                  </select>
                </Field>
                <Field label="To" htmlFor="saved-to">
                  <select id="saved-to" name="target_language" defaultValue="es">
                    {Object.entries(LANGS).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                  </select>
                </Field>
              </div>
              <Field label="Original text" htmlFor="saved-source" required><textarea id="saved-source" name="source_text" rows={3} maxLength={4000} required placeholder="Original school message" /></Field>
              <Field label="Translated text" htmlFor="saved-translated" required><textarea id="saved-translated" name="translated_text" rows={3} maxLength={4000} required placeholder="Reviewed translation" /></Field>
              <Field label="Context" htmlFor="saved-context" hint="Say when this phrase is safe to use."><input id="saved-context" name="context" maxLength={600} placeholder="e.g. Everyday attendance message; review names before sending." /></Field>
              <button className="btn btn-primary" type="submit"><Icon name="save" /> Save phrase</button>
              <p className="hint">Only you can edit or archive this phrase. Sharing sends one in-app notification and read-only access to the selected school member.</p>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
