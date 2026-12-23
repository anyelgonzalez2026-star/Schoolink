"use client";

import { useState } from "react";
import { createForm } from "@/app/actions/workspace";
import { Icon } from "@/components/icons";
import { Field } from "@/components/ui";

type DraftField = { id: string; label: string; type: string; required: boolean; options: string };

const TYPES = [
  ["text", "Short text"],
  ["textarea", "Long answer"],
  ["select", "Choice list"],
  ["checkbox", "Yes / no"],
  ["number", "Number"],
  ["date", "Date"],
];

export function FormBuilder() {
  const [fields, setFields] = useState<DraftField[]>([
    { id: "f1", label: "", type: "text", required: true, options: "" },
  ]);

  function update(id: string, patch: Partial<DraftField>) {
    setFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }
  function add() {
    setFields((prev) => [...prev, { id: `f${Date.now()}`, label: "", type: "text", required: false, options: "" }]);
  }
  function remove(id: string) {
    setFields((prev) => (prev.length > 1 ? prev.filter((f) => f.id !== id) : prev));
  }

  const serialized = JSON.stringify(
    fields.map((f) => ({
      label: f.label,
      type: f.type,
      required: f.required,
      options: f.type === "select" ? f.options.split(",").map((o) => o.trim()).filter(Boolean) : [],
    }))
  );

  return (
    <form action={createForm}>
      <input type="hidden" name="fields" value={serialized} />
      <Field label="Form title" htmlFor="form-title" required>
        <input id="form-title" name="title" required maxLength={140} placeholder="e.g. Science Fair Registration" />
      </Field>
      <Field label="Instructions or description" htmlFor="form-description">
        <textarea id="form-description" name="description" rows={2} maxLength={2000} placeholder="Tell people what this form is for and when it closes." />
      </Field>
      <div className="row-between" style={{ margin: "10px 0 8px" }}>
        <label style={{ margin: 0 }}>Fields</label>
        <button type="button" className="btn btn-sm" onClick={add}><Icon name="plus" /> Add field</button>
      </div>
      <div className="stack-sm">
        {fields.map((f, i) => (
          <div key={f.id} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 10, background: "var(--surface-2)" }}>
            <div className="row" style={{ gap: 8, alignItems: "flex-start" }}>
              <span className="badge" style={{ marginTop: 8 }}>{i + 1}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="form-grid" style={{ gap: 8 }}>
                  <input aria-label={`Field ${i + 1} label`} value={f.label} onChange={(e) => update(f.id, { label: e.target.value })} placeholder="Question or label" maxLength={120} />
                  <select aria-label={`Field ${i + 1} type`} value={f.type} onChange={(e) => update(f.id, { type: e.target.value })}>
                    {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </div>
                {f.type === "select" ? (
                  <input style={{ marginTop: 7 }} value={f.options} onChange={(e) => update(f.id, { options: e.target.value })} placeholder="Options separated by commas" aria-label={`Field ${i + 1} options`} />
                ) : null}
                <label className="check" style={{ margin: "7px 0 0" }}>
                  <input type="checkbox" checked={f.required} onChange={(e) => update(f.id, { required: e.target.checked })} /> Required
                </label>
              </div>
              <button type="button" className="icon-btn" onClick={() => remove(f.id)} aria-label={`Remove field ${i + 1}`} disabled={fields.length === 1}><Icon name="trash" /></button>
            </div>
          </div>
        ))}
      </div>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary"><Icon name="forms" /> Publish form</button>
        <span className="hint">Published to your school. The form owner sees responses.</span>
      </div>
    </form>
  );
}
