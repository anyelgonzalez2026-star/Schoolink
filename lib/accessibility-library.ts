import { ACCESSIBILITY_LANGUAGES, parseJsonObject } from "./accessibility";

export type LibraryFieldType = "text" | "textarea" | "number" | "select" | "checkbox" | "url" | "language" | "quiz";

export type LibraryField = {
  name: string;
  label: string;
  type: LibraryFieldType;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  options?: Array<{ value: string; label: string }>;
};

export type LibraryTopic = {
  key: string;
  app: string;
  label: string;
  short: string;
  blurb: string;
  fields: LibraryField[];
};

const YES_NO = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];

export const LIBRARY_TOPICS: LibraryTopic[] = [
  {
    key: "sr",
    app: "a11y_sr_guide",
    label: "Screen reader guides",
    short: "Screen reader",
    blurb:
      "Write the steps a screen-reader user needs for one resource: what to open first, how the page is labelled, and which landmarks to use. Sharing sends an in-app notice; the guide does not change how a screen reader reads the page.",
    fields: [
      { name: "target", label: "Page or resource", type: "text", required: true, placeholder: "Biology 10A — cell structure reading" },
      { name: "steps", label: "Reading steps", type: "textarea", required: true, placeholder: "Open the reading. Move to the main landmark. Read the headings in order…" },
      { name: "landmarks", label: "Landmark and label notes", type: "text", placeholder: "One main region, labelled navigation, table captions" },
      { name: "verified_with", label: "Verified with", type: "text", placeholder: "NVDA 2025 with Firefox" },
    ],
  },
  {
    key: "keyboard",
    app: "a11y_keyboard_profile",
    label: "Keyboard shortcut profiles",
    short: "Keyboard",
    blurb:
      "Record a shortcut profile for a class or staff group. The app always keeps its built-in keys (Alt+1, Alt+2, Escape); a profile documents extra device or browser keys and who tested them.",
    fields: [
      { name: "bindings", label: "Key bindings", type: "textarea", required: true, placeholder: "Skip to content = Alt+1\nAccessibility controls = Alt+2\nStop speech = Escape" },
      { name: "platform", label: "Device or platform", type: "text", placeholder: "Windows laptop with Chrome" },
      { name: "verified_with", label: "Tested by", type: "text", placeholder: "Assistive technology review" },
      { name: "notes", label: "Notes", type: "text" },
    ],
  },
  {
    key: "text",
    app: "a11y_text_preset",
    label: "Text presentation presets",
    short: "Text presets",
    blurb:
      "Save a reading preset that another person can apply in one step. Applying a preset writes it to that person's own accessibility profile. It never changes another account.",
    fields: [
      { name: "text_size", label: "Text size (%)", type: "number", min: 90, max: 140 },
      {
        name: "line_spacing",
        label: "Line spacing",
        type: "select",
        options: ["1.3", "1.5", "1.65", "1.9", "2.1", "2.3"].map((value) => ({ value, label: value })),
      },
      { name: "wide_font", label: "Wide, simple font", type: "checkbox" },
      { name: "contrast", label: "High contrast", type: "checkbox" },
      { name: "reduced_motion", label: "Reduce motion", type: "checkbox" },
      { name: "reading_ruler", label: "Reading ruler", type: "checkbox" },
      { name: "font_family", label: "Font family", type: "select", options: [
        { value: "system", label: "System" },
        { value: "sans", label: "Simple sans" },
        { value: "serif", label: "Serif" },
        { value: "dyslexic", label: "Wide spacing" },
      ] },
    ],
  },
  {
    key: "transcript",
    app: "a11y_transcript",
    label: "Captions and transcripts",
    short: "Transcripts",
    blurb:
      "Type a transcript for a class video or audio file. This build has no automatic speech-to-text provider, so the transcript is written by a person and marked as manual. A caption request records who needs captions; it does not create machine captions.",
    fields: [
      { name: "media_url", label: "Media link (optional)", type: "url", placeholder: "https://…" },
      { name: "language", label: "Language", type: "language" },
      { name: "transcript", label: "Transcript text", type: "textarea", required: true },
      { name: "manual", label: "Written by a person", type: "checkbox" },
      { name: "captions_requested", label: "Captions were requested", type: "checkbox" },
    ],
  },
  {
    key: "language",
    app: "a11y_language_glossary",
    label: "Language support glossaries",
    short: "Glossaries",
    blurb:
      "Build a short subject glossary in two languages for a class. A person writes each translation; no machine translation provider is configured, so the record says manual.",
    fields: [
      { name: "language", label: "Support language", type: "language" },
      { name: "subject", label: "Subject", type: "text", placeholder: "Biology" },
      { name: "term", label: "Term", type: "text", required: true },
      { name: "translation", label: "Translation or plain-language wording", type: "text", required: true },
      { name: "manual", label: "Translation written by a person", type: "checkbox" },
      { name: "notes", label: "Usage note", type: "text" },
    ],
  },
  {
    key: "reading",
    app: "a11y_reading_resource",
    label: "Reading assistance resources",
    short: "Reading",
    blurb:
      "List texts, audio and print versions that support reading for a class. A resource can carry a reading level and an estimated time. It does not generate audio or simplify text.",
    fields: [
      {
        name: "format",
        label: "Format",
        type: "select",
        options: [
          { value: "text", label: "Text" },
          { value: "audio", label: "Audio" },
          { value: "print", label: "Print" },
          { value: "mixed", label: "Mixed" },
        ],
      },
      { name: "reading_level", label: "Reading level", type: "text", placeholder: "Grade 9" },
      { name: "url", label: "Resource link", type: "url", placeholder: "https://…" },
      { name: "minutes", label: "Estimated minutes", type: "number", min: 1, max: 180 },
      { name: "audio_available", label: "Audio version exists", type: "checkbox" },
    ],
  },
  {
    key: "speech",
    app: "a11y_dictation_passage",
    label: "Speech input passages",
    short: "Dictation",
    blurb:
      "Save a practice passage for browser dictation. Speech input uses the browser speech service and works only where the browser supports it. Nothing is recorded or sent to Schoolink.",
    fields: [
      { name: "passage", label: "Practice passage", type: "textarea", required: true },
      { name: "language", label: "Language", type: "language" },
      { name: "target_words", label: "Target words", type: "text", placeholder: "photosynthesis, chloroplast" },
      {
        name: "difficulty",
        label: "Level",
        type: "select",
        options: [
          { value: "easy", label: "Easy" },
          { value: "medium", label: "Medium" },
          { value: "hard", label: "Hard" },
        ],
      },
    ],
  },
  {
    key: "focus",
    app: "a11y_focus_plan",
    label: "Focus and cognitive support plans",
    short: "Focus plans",
    blurb:
      "A support plan for a student: focus length, break length, movement and seating. It is not a diagnosis. Staff can share it with named staff or a class team; verified family can read a shared plan.",
    fields: [
      { name: "focus_minutes", label: "Focus minutes", type: "number", min: 5, max: 90 },
      { name: "break_minutes", label: "Break minutes", type: "number", min: 1, max: 30 },
      { name: "movement", label: "Movement or sensory breaks", type: "text", placeholder: "Walk to the water fountain after each task" },
      { name: "seating", label: "Seating or environment", type: "text", placeholder: "Front row, away from the door" },
      { name: "check_in", label: "Check-in step", type: "text", placeholder: "Show the finished task to the teacher" },
    ],
  },
  {
    key: "assessment",
    app: "a11y_assessment_config",
    label: "Accessible assessment setups",
    short: "Assessments",
    blurb:
      "Record how an assessment is made accessible: extra time, a reader, large print, breaks and a quiet room. A setup can link to a quiz you can teach. It does not change the quiz timer by itself; the linked accommodation does that.",
    fields: [
      { name: "quiz_id", label: "Assessment", type: "quiz" },
      { name: "extra_minutes", label: "Extra minutes", type: "number", min: 0, max: 120 },
      {
        name: "presentation",
        label: "Presentation",
        type: "select",
        options: [
          { value: "standard", label: "Standard" },
          { value: "large_print", label: "Large print" },
          { value: "reader", label: "Reader or text-to-speech" },
          { value: "plain_language", label: "Plain language" },
        ],
      },
      { name: "breaks", label: "Scheduled breaks", type: "checkbox" },
      { name: "quiet_room", label: "Quiet room", type: "checkbox" },
      { name: "notes", label: "Setup notes", type: "text" },
    ],
  },
];

export function topicByKey(key: string | null | undefined): LibraryTopic {
  return LIBRARY_TOPICS.find((topic) => topic.key === key) || LIBRARY_TOPICS[0];
}

export function topicByApp(app: string): LibraryTopic | undefined {
  return LIBRARY_TOPICS.find((topic) => topic.app === app);
}

export type LibraryMeta = {
  shared_with?: string[];
  shared_class_id?: string | null;
  pinned?: boolean;
  archived?: boolean;
  reviewed_by?: string | null;
  reviewed_by_name?: string | null;
  review_note?: string | null;
  reviewed_at?: string | null;
  created_by_name?: string | null;
  labels?: string[];
  [key: string]: unknown;
};

export function parseLibraryMeta(value: string | null | undefined): LibraryMeta {
  const raw = parseJsonObject(value);
  const meta: LibraryMeta = { ...raw };
  meta.shared_with = Array.isArray(raw.shared_with)
    ? (raw.shared_with as unknown[]).filter((id): id is string => typeof id === "string")
    : [];
  meta.pinned = raw.pinned === true;
  meta.archived = raw.archived === true;
  meta.labels = Array.isArray(raw.labels)
    ? (raw.labels as unknown[]).filter((label): label is string => typeof label === "string").slice(0, 12)
    : [];
  return meta;
}

export function libraryFieldValue(meta: LibraryMeta, field: LibraryField): string | boolean {
  const value = meta[field.name];
  if (field.type === "checkbox") return value === true;
  if (value === null || value === undefined) {
    if (field.type === "number") return String(field.min ?? 0);
    if (field.type === "select") return field.options?.[0]?.value ?? "";
    if (field.type === "language") return "en";
    return "";
  }
  return String(value);
}

export function libraryFieldLabel(topic: LibraryTopic, name: string): string {
  const field = topic.fields.find((entry) => entry.name === name);
  if (!field) return name.replace(/_/g, " ");
  if (field.type === "checkbox") return field.label;
  if (field.type === "language") {
    return ACCESSIBILITY_LANGUAGES.find((language) => language.code === name)?.label ?? field.label;
  }
  return field.label;
}

export function describeLibraryValue(field: LibraryField, value: unknown): string {
  if (field.type === "checkbox") return value === true ? "Yes" : "No";
  if (field.type === "language") {
    return ACCESSIBILITY_LANGUAGES.find((language) => language.code === String(value))?.label ?? String(value ?? "");
  }
  if (field.type === "select") {
    return field.options?.find((option) => option.value === String(value))?.label ?? String(value ?? "");
  }
  return String(value ?? "");
}

export function librarySummary(topic: LibraryTopic, meta: LibraryMeta): string {
  const first = topic.fields.find((field) => field.type === "text" && meta[field.name]);
  if (first) return String(meta[first.name]).slice(0, 160);
  const second = topic.fields.find((field) => meta[field.name]);
  if (second) return `${second.label}: ${describeLibraryValue(second, meta[second.name])}`.slice(0, 160);
  return "No details recorded.";
}

export const LIBRARY_LABELS = ["reading", "assessment", "family", "staff", "urgent", "reviewed"];

export const YES_NO_OPTIONS = YES_NO;
