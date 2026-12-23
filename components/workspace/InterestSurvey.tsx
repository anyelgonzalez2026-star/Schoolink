"use client";

import { useMemo, useState } from "react";
import { saveInterestResult } from "@/app/actions/workspace";
import { Icon } from "@/components/icons";

const CATEGORIES = ["Science", "Technology", "Creative", "People", "Business", "Hands-on"] as const;
type Category = (typeof CATEGORIES)[number];

const QUESTIONS: Array<{ prompt: string; options: Array<{ label: string; category: Category }> }> = [
  { prompt: "Which activity sounds most interesting?", options: [
    { label: "Testing a hypothesis in a lab", category: "Science" },
    { label: "Building a small robot", category: "Technology" },
    { label: "Designing a poster for a school event", category: "Creative" },
    { label: "Helping a new student settle in", category: "People" },
  ] },
  { prompt: "A club needs a volunteer. You choose:", options: [
    { label: "Analyse the survey results", category: "Science" },
    { label: "Set up the club website", category: "Technology" },
    { label: "Make the announcement video", category: "Creative" },
    { label: "Organise the sign-up roster", category: "Business" },
  ] },
  { prompt: "Which school project would you enjoy most?", options: [
    { label: "A water quality study", category: "Science" },
    { label: "A budget for the class trip", category: "Business" },
    { label: "A mural for the library", category: "Creative" },
    { label: "A repair project in the workshop", category: "Hands-on" },
  ] },
  { prompt: "When your group is stuck, you usually:", options: [
    { label: "Look for evidence and test ideas", category: "Science" },
    { label: "Find a digital tool that helps", category: "Technology" },
    { label: "Talk to each person and listen", category: "People" },
    { label: "Break the task into a plan", category: "Business" },
  ] },
  { prompt: "Which work environment appeals to you?", options: [
    { label: "A research laboratory", category: "Science" },
    { label: "A creative studio", category: "Creative" },
    { label: "A community centre", category: "People" },
    { label: "An outdoor site or workshop", category: "Hands-on" },
  ] },
  { prompt: "Which skill would you like to improve?", options: [
    { label: "Data analysis", category: "Science" },
    { label: "Programming", category: "Technology" },
    { label: "Public speaking", category: "People" },
    { label: "Project planning", category: "Business" },
  ] },
  { prompt: "A local business asks for help. What do you offer?", options: [
    { label: "Measure what is working", category: "Science" },
    { label: "Build a simple booking system", category: "Technology" },
    { label: "Design its brand", category: "Creative" },
    { label: "Repair its equipment", category: "Hands-on" },
  ] },
  { prompt: "Which class would you take as an elective?", options: [
    { label: "Marine biology", category: "Science" },
    { label: "Graphic design", category: "Creative" },
    { label: "Entrepreneurship", category: "Business" },
    { label: "Woodwork and engineering", category: "Hands-on" },
  ] },
  { prompt: "Which result feels best?", options: [
    { label: "A clear finding from an experiment", category: "Science" },
    { label: "An app that works smoothly", category: "Technology" },
    { label: "A friend who feels supported", category: "People" },
    { label: "A finished object you made", category: "Hands-on" },
  ] },
  { prompt: "In a future job, you want to:", options: [
    { label: "Discover something new", category: "Science" },
    { label: "Create something original", category: "Creative" },
    { label: "Lead a team", category: "Business" },
    { label: "Help people every day", category: "People" },
  ] },
];

export function InterestSurvey({ initialTop }: { initialTop?: string | null }) {
  const [answers, setAnswers] = useState<Record<number, Category>>({});
  const [showResult, setShowResult] = useState(false);

  const done = Object.keys(answers).length;
  const scores = useMemo(() => {
    const counts: Record<string, number> = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
    for (const c of Object.values(answers)) counts[c] += 1;
    const result: Record<string, number> = {};
    for (const c of CATEGORIES) result[c] = Math.round((counts[c] / QUESTIONS.length) * 100);
    return result;
  }, [answers]);
  const ranked = useMemo(() => [...CATEGORIES].sort((a, b) => scores[b] - scores[a]), [scores]);
  const top = ranked[0];
  const complete = done === QUESTIONS.length;

  return (
    <div>
      {initialTop ? (
        <div className="alert alert-info" style={{ marginBottom: 12 }}>
          <Icon name="target" />
          <div>Your saved result leans toward <strong>{initialTop}</strong>. Retake the survey any time; saving replaces the previous result.</div>
        </div>
      ) : null}
      <div className="stack-sm">
        {QUESTIONS.map((q, qi) => (
          <fieldset key={qi} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 12, margin: 0 }}>
            <legend style={{ fontSize: 12.5, fontWeight: 650, padding: "0 5px" }}>{qi + 1}. {q.prompt}</legend>
            <div className="grid grid-2" style={{ gap: 7 }}>
              {q.options.map((o) => (
                <label key={o.label} className={`option ${answers[qi] === o.category ? "selected" : ""}`} style={{ fontSize: 12 }}>
                  <input type="radio" name={`q${qi}`} checked={answers[qi] === o.category} onChange={() => { setAnswers((p) => ({ ...p, [qi]: o.category })); setShowResult(false); }} />
                  <span>{o.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <div className="form-actions" style={{ marginTop: 12 }}>
        <button type="button" className="btn" disabled={!complete} onClick={() => setShowResult(true)}><Icon name="activity" /> See my result</button>
        <span className="hint">{done}/{QUESTIONS.length} answered</span>
        {Object.keys(answers).length ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setAnswers({}); setShowResult(false); }}>Clear answers</button> : null}
      </div>

      {showResult && complete ? (
        <div className="card mt-2" style={{ padding: 16, background: "var(--surface-2)" }}>
          <div className="row-between wrap">
            <div>
              <div className="tiny muted" style={{ textTransform: "uppercase", letterSpacing: ".08em" }}>Strongest interest area</div>
              <div style={{ fontSize: 22, fontWeight: 700 }}>{top}</div>
            </div>
            <form action={saveInterestResult}>
              <input type="hidden" name="scores" value={JSON.stringify(scores)} />
              <input type="hidden" name="top" value={top} />
              <button className="btn btn-primary" type="submit"><Icon name="save" /> Save my result</button>
            </form>
          </div>
          <div className="stack-sm" style={{ marginTop: 12 }}>
            {ranked.map((c) => (
              <div key={c}>
                <div className="row-between tiny"><span>{c}</span><span className="strong">{scores[c]}%</span></div>
                <div className="progress"><span style={{ width: `${scores[c]}%` }} /></div>
              </div>
            ))}
          </div>
          <p className="hint" style={{ marginTop: 10 }}>This is a self-report interest activity, not a psychological test or a career decision. Use it to start a conversation with a counselor.</p>
        </div>
      ) : null}
    </div>
  );
}
