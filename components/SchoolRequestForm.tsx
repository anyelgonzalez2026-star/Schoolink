import { requestSchoolAddAction } from "@/app/actions/onboarding";
import { Field } from "./ui";

const LEVEL_OPTIONS = [
  "Elementary, Middle, High",
  "Elementary",
  "Middle",
  "High",
  "Elementary, Middle",
  "Middle, High",
  "Higher education",
  "Higher education, Vocational",
  "Vocational",
  "Adult education",
];

export type SchoolRequestDefaults = {
  directoryId?: string | null;
  schoolName?: string | null;
  country?: string | null;
  countryCode?: string | null;
  region?: string | null;
  city?: string | null;
  schoolType?: string | null;
  levels?: string | null;
  website?: string | null;
};

/** Shared new-school / correction form. A request never grants membership. */
export function SchoolRequestForm({
  mode = "add",
  defaults,
  types,
  from = "public",
}: {
  mode?: "add" | "correction";
  defaults?: SchoolRequestDefaults;
  types: readonly string[];
  from?: "public" | "onboarding";
}) {
  const levelDefault = defaults?.levels && LEVEL_OPTIONS.includes(defaults.levels) ? defaults.levels : LEVEL_OPTIONS[0];
  return (
    <form action={requestSchoolAddAction}>
      <input type="hidden" name="type" value={mode} />
      <input type="hidden" name="from" value={from} />
      {defaults?.directoryId ? <input type="hidden" name="directory_id" value={defaults.directoryId} /> : null}
      <div className="form-grid">
        <Field label="Official school name" htmlFor={`request-name-${mode}`} required>
          <input id={`request-name-${mode}`} name="school_name" required defaultValue={defaults?.schoolName || ""} placeholder="e.g. Springfield High School" />
        </Field>
        <Field label="Country" htmlFor={`request-country-${mode}`} required>
          <input id={`request-country-${mode}`} name="country" required defaultValue={defaults?.country || ""} placeholder="e.g. United States" />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="State, province, or region" htmlFor={`request-region-${mode}`}>
          <input id={`request-region-${mode}`} name="region" defaultValue={defaults?.region || ""} placeholder="e.g. Illinois" />
        </Field>
        <Field label="City" htmlFor={`request-city-${mode}`} required>
          <input id={`request-city-${mode}`} name="city" required defaultValue={defaults?.city || ""} placeholder="e.g. Springfield" />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Institution type" htmlFor={`request-type-${mode}`} required>
          <select id={`request-type-${mode}`} name="school_type" defaultValue={defaults?.schoolType || "Public school"}>
            {types.map((type) => <option key={type} value={type}>{type}</option>)}
          </select>
        </Field>
        <Field label="Education levels" htmlFor={`request-levels-${mode}`} required>
          <select id={`request-levels-${mode}`} name="levels" defaultValue={levelDefault}>
            {LEVEL_OPTIONS.map((level) => <option key={level} value={level}>{level}</option>)}
          </select>
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Official website (optional)" htmlFor={`request-website-${mode}`}>
          <input id={`request-website-${mode}`} name="website" type="url" defaultValue={defaults?.website || ""} placeholder="https://school.example.edu" />
        </Field>
        <Field label="Country code (optional)" htmlFor={`request-code-${mode}`} hint="Two letters, e.g. US, GB, KE.">
          <input id={`request-code-${mode}`} name="country_code" maxLength={2} defaultValue={defaults?.countryCode || ""} placeholder="US" />
        </Field>
      </div>
      <Field label={mode === "correction" ? "What should be corrected?" : "Anything else reviewers should know?"} htmlFor={`request-note-${mode}`}>
        <textarea id={`request-note-${mode}`} name="note" rows={3} defaultValue="" placeholder={mode === "correction" ? "Describe the corrected name, location, type, or website." : "Optional note for the review team."} />
      </Field>
      <button className="btn btn-primary" type="submit">{mode === "correction" ? "Submit correction request" : "Submit school request"}</button>
      <p className="hint" style={{ marginTop: 8 }}>An administrator reviews every request. Submitting a request does not create or verify a school membership.</p>
    </form>
  );
}
