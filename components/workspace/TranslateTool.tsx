"use client";

import { useMemo, useState, useTransition } from "react";
import { translateText } from "@/app/actions/workspace";
import { Icon } from "@/components/icons";

type Lang = "en" | "es" | "fr";
const LANG_NAME: Record<Lang, string> = { en: "English", es: "Spanish", fr: "French" };

const GLOSSARY: Array<{ en: string; es: string; fr: string }> = [
  { en: "school", es: "escuela", fr: "école" },
  { en: "student", es: "estudiante", fr: "étudiant" },
  { en: "teacher", es: "profesor", fr: "professeur" },
  { en: "parent", es: "padre", fr: "parent" },
  { en: "class", es: "clase", fr: "classe" },
  { en: "classroom", es: "aula", fr: "salle de classe" },
  { en: "assignment", es: "tarea", fr: "devoir" },
  { en: "homework", es: "tarea", fr: "devoirs" },
  { en: "grade", es: "nota", fr: "note" },
  { en: "test", es: "examen", fr: "examen" },
  { en: "exam", es: "examen", fr: "examen" },
  { en: "library", es: "biblioteca", fr: "bibliothèque" },
  { en: "book", es: "libro", fr: "livre" },
  { en: "calendar", es: "calendario", fr: "calendrier" },
  { en: "meeting", es: "reunión", fr: "réunion" },
  { en: "message", es: "mensaje", fr: "message" },
  { en: "notification", es: "notificación", fr: "notification" },
  { en: "help", es: "ayuda", fr: "aide" },
  { en: "today", es: "hoy", fr: "aujourd'hui" },
  { en: "tomorrow", es: "mañana", fr: "demain" },
  { en: "monday", es: "lunes", fr: "lundi" },
  { en: "tuesday", es: "martes", fr: "mardi" },
  { en: "wednesday", es: "miércoles", fr: "mercredi" },
  { en: "thursday", es: "jueves", fr: "jeudi" },
  { en: "friday", es: "viernes", fr: "vendredi" },
  { en: "science", es: "ciencia", fr: "science" },
  { en: "mathematics", es: "matemáticas", fr: "mathématiques" },
  { en: "history", es: "historia", fr: "histoire" },
  { en: "reading", es: "lectura", fr: "lecture" },
  { en: "writing", es: "escritura", fr: "écriture" },
  { en: "question", es: "pregunta", fr: "question" },
  { en: "answer", es: "respuesta", fr: "réponse" },
  { en: "project", es: "proyecto", fr: "projet" },
  { en: "report", es: "informe", fr: "rapport" },
  { en: "family", es: "familia", fr: "famille" },
  { en: "child", es: "niño", fr: "enfant" },
  { en: "guardian", es: "tutor", fr: "tuteur" },
  { en: "principal", es: "director", fr: "directeur" },
  { en: "counselor", es: "consejero", fr: "conseiller" },
  { en: "librarian", es: "bibliotecario", fr: "bibliothécaire" },
  { en: "attendance", es: "asistencia", fr: "présence" },
  { en: "late", es: "tarde", fr: "en retard" },
  { en: "absent", es: "ausente", fr: "absent" },
  { en: "present", es: "presente", fr: "présent" },
  { en: "please", es: "por favor", fr: "s'il vous plaît" },
  { en: "thank you", es: "gracias", fr: "merci" },
  { en: "good morning", es: "buenos días", fr: "bonjour" },
  { en: "good afternoon", es: "buenas tardes", fr: "bon après-midi" },
  { en: "goodbye", es: "adiós", fr: "au revoir" },
  { en: "yes", es: "sí", fr: "oui" },
  { en: "no", es: "no", fr: "non" },
  { en: "welcome", es: "bienvenido", fr: "bienvenue" },
  { en: "congratulations", es: "felicitaciones", fr: "félicitations" },
  { en: "deadline", es: "fecha límite", fr: "date limite" },
  { en: "schedule", es: "horario", fr: "emploi du temps" },
  { en: "resources", es: "recursos", fr: "ressources" },
  { en: "assessment", es: "evaluación", fr: "évaluation" },
  { en: "progress", es: "progreso", fr: "progrès" },
  { en: "agent", es: "agente", fr: "agent" },
  { en: "research", es: "investigación", fr: "recherche" },
  { en: "career", es: "carrera", fr: "carrière" },
  { en: "portfolio", es: "portafolio", fr: "portefeuille" },
  { en: "certificate", es: "certificado", fr: "certificat" },
  { en: "club", es: "club", fr: "club" },
  { en: "event", es: "evento", fr: "événement" },
  { en: "translation", es: "traducción", fr: "traduction" },
  { en: "accommodation", es: "adaptación", fr: "aménagement" },
  { en: "accessibility", es: "accesibilidad", fr: "accessibilité" },
];

const PHRASES: Array<{ en: string; es: string; fr: string }> = [
  { en: "how are you", es: "¿cómo estás?", fr: "comment allez-vous ?" },
  { en: "see you tomorrow", es: "hasta mañana", fr: "à demain" },
  { en: "the assignment is due friday", es: "la tarea vence el viernes", fr: "le devoir est à rendre vendredi" },
  { en: "please contact the school", es: "por favor comuníquese con la escuela", fr: "veuillez contacter l'école" },
  { en: "my child will be absent today", es: "mi hijo estará ausente hoy", fr: "mon enfant sera absent aujourd'hui" },
  { en: "where is the library", es: "¿dónde está la biblioteca?", fr: "où est la bibliothèque ?" },
  { en: "i need help with this", es: "necesito ayuda con esto", fr: "j'ai besoin d'aide avec ceci" },
  { en: "thank you for your help", es: "gracias por su ayuda", fr: "merci pour votre aide" },
];

function buildIndex(from: Lang, to: Lang) {
  const map = new Map<string, string>();
  for (const row of [...PHRASES, ...GLOSSARY]) {
    const key = row[from].toLowerCase().replace(/[¿?¡!.]/g, "").trim();
    if (key && !map.has(key)) map.set(key, row[to]);
  }
  return map;
}

export function TranslateTool({ machineAvailable }: { machineAvailable: boolean }) {
  const [source, setSource] = useState<Lang>("en");
  const [target, setTarget] = useState<Lang>("es");
  const [text, setText] = useState("");
  const [output, setOutput] = useState("");
  const [info, setInfo] = useState<{ mode: string; found?: number; total?: number; note?: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const index = useMemo(() => buildIndex(source, target), [source, target]);

  function glossaryTranslate(value: string) {
    const cleaned = value.trim();
    if (!cleaned) return { text: "", found: 0, total: 0 };
    const whole = index.get(cleaned.toLowerCase().replace(/[¿?¡!.]/g, "").trim());
    if (whole) return { text: whole, found: 1, total: 1 };
    const tokens = cleaned.split(/(\s+|[.,;:!?¿¡])/);
    let found = 0;
    let total = 0;
    const translated = tokens.map((token) => {
      if (!token || /^\s+$/.test(token) || /^[.,;:!?¿¡]$/.test(token)) return token;
      total += 1;
      const hit = index.get(token.toLowerCase().replace(/[¿?¡!.]/g, ""));
      if (hit) { found += 1; return hit; }
      return token;
    }).join("");
    return { text: translated, found, total };
  }

  function runGlossary() {
    const result = glossaryTranslate(text);
    setOutput(result.text);
    setInfo({
      mode: "glossary", found: result.found, total: result.total,
      note: result.total && result.found < result.total ? "Words not in the school glossary stay unchanged." : undefined,
    });
  }

  function runMachine() {
    startTransition(async () => {
      const result = await translateText(text, target);
      if (result.ok && result.text) {
        setOutput(result.text);
        setInfo({ mode: "machine", note: "Machine translation via the configured LibreTranslate endpoint. Review important school communications." });
      } else {
        runGlossary();
        setInfo((prev) => ({ mode: "glossary", found: prev?.found, total: prev?.total, note: result.reason || "Machine translation unavailable." }));
      }
    });
  }

  function speak(value: string, lang: Lang) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(value);
    utterance.lang = lang === "en" ? "en-US" : lang === "es" ? "es-ES" : "fr-FR";
    utterance.rate = 0.95;
    window.speechSynthesis.speak(utterance);
  }

  function swap() {
    setSource(target);
    setTarget(source);
    if (output) { setText(output); setOutput(""); setInfo(null); }
  }

  return (
    <div>
      <div className="row wrap mb-2">
        <div className="row" style={{ gap: 6 }}>
          <label htmlFor="source-lang" style={{ margin: 0 }}>From</label>
          <select id="source-lang" value={source} onChange={(e) => { const v = e.target.value as Lang; setSource(v); if (v === target) setTarget(v === "en" ? "es" : "en"); setInfo(null); setOutput(""); }} style={{ width: 130 }}>
            {(["en", "es", "fr"] as Lang[]).map((l) => <option key={l} value={l}>{LANG_NAME[l]}</option>)}
          </select>
        </div>
        <button type="button" className="btn btn-sm" onClick={swap} aria-label="Swap languages"><Icon name="refresh" /></button>
        <div className="row" style={{ gap: 6 }}>
          <label htmlFor="target-lang" style={{ margin: 0 }}>To</label>
          <select id="target-lang" value={target} onChange={(e) => { const v = e.target.value as Lang; setTarget(v); if (v === source) setSource(v === "en" ? "es" : "en"); setInfo(null); setOutput(""); }} style={{ width: 130 }}>
            {(["en", "es", "fr"] as Lang[]).map((l) => <option key={l} value={l}>{LANG_NAME[l]}</option>)}
          </select>
        </div>
        <span className={`badge ${machineAvailable ? "badge-green" : "badge-amber"}`}>{machineAvailable ? "Machine endpoint configured" : "Glossary mode"}</span>
      </div>

      <div className="grid grid-2">
        <div>
          <label htmlFor="translate-input">Text</label>
          <textarea id="translate-input" value={text} onChange={(e) => { setText(e.target.value); setInfo(null); }} rows={7} maxLength={2000} placeholder="Type a word, phrase, or sentence for school communication." />
          <div className="row wrap" style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-primary" onClick={runGlossary} disabled={!text.trim()}><Icon name="globe" /> Translate with glossary</button>
            {machineAvailable ? <button type="button" className="btn" onClick={runMachine} disabled={!text.trim() || pending}>{pending ? "Translating…" : "Use machine translation"}</button> : null}
            <button type="button" className="btn btn-sm" onClick={() => speak(text, source)} disabled={!text.trim()} aria-label="Read source text aloud"><Icon name="volume" /> Read</button>
          </div>
        </div>
        <div>
          <label htmlFor="translate-output">Translation</label>
          <textarea id="translate-output" value={output} readOnly rows={7} placeholder="The translation appears here." />
          <div className="row wrap" style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-sm" onClick={() => speak(output, target)} disabled={!output} aria-label="Read translated text aloud"><Icon name="volume" /> Read translation</button>
            <button type="button" className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(output).catch(() => {}); }} disabled={!output}><Icon name="file" /> Copy</button>
            {output ? <button type="button" className="btn btn-sm btn-ghost" onClick={() => { const prev = output; setText(prev); setOutput(""); }}>Use as new input</button> : null}
          </div>
        </div>
      </div>

      {info ? (
        <div className={`alert ${info.mode === "machine" ? "alert-success" : "alert-info"}`} style={{ marginTop: 12 }}>
          <Icon name={info.mode === "machine" ? "checkCircle" : "info"} />
          <div>
            <strong>{info.mode === "machine" ? "Machine translation" : "School glossary mode"}.</strong>{" "}
            {info.mode === "glossary" && info.total
              ? `${info.found} of ${info.total} words matched the glossary. `
              : ""}
            {info.note || "Glossary mode replaces known words and school phrases. It does not understand grammar."}
          </div>
        </div>
      ) : null}

      <div className="mt-3">
        <h3 style={{ fontSize: 14, marginBottom: 6 }}>Phrasebook</h3>
        <div className="grid grid-2">
          {PHRASES.slice(0, 6).map((p) => (
            <button key={p.en} type="button" className="card" style={{ textAlign: "left", padding: 10, cursor: "pointer" }} onClick={() => { setText(p[source]); }}>
              <div className="small strong">{p[source]}</div>
              <div className="tiny muted">{p[target]}</div>
            </button>
          ))}
        </div>
      </div>
      <p className="hint" style={{ marginTop: 12 }}>
        Limitations: glossary mode is not full machine translation. It translates known school vocabulary only. A configured LibreTranslate endpoint gives sentence-level machine translation; machine output can be wrong and should be reviewed for official school communication.
      </p>
    </div>
  );
}
