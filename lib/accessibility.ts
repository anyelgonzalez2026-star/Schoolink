export const ACCESSIBILITY_LANGUAGES = [
  { code: "en", label: "English", direction: "ltr" },
  { code: "es", label: "Spanish", direction: "ltr" },
  { code: "fr", label: "French", direction: "ltr" },
  { code: "pt", label: "Portuguese", direction: "ltr" },
  { code: "vi", label: "Vietnamese", direction: "ltr" },
  { code: "zh", label: "Chinese", direction: "ltr" },
  { code: "ar", label: "Arabic", direction: "rtl" },
  { code: "he", label: "Hebrew", direction: "rtl" },
] as const;

export const ACCOMMODATION_TYPES = [
  { key: "extended_time", label: "Extended time", assessment: true },
  { key: "reader", label: "Reader or text-to-speech", assessment: true },
  { key: "scribe", label: "Scribe or speech-to-text", assessment: true },
  { key: "quiet_room", label: "Quiet room", assessment: true },
  { key: "breaks", label: "Movement or sensory breaks", assessment: true },
  { key: "large_print", label: "Large print", assessment: false },
  { key: "captions", label: "Captions or transcript", assessment: true },
  { key: "visual_support", label: "Visual access support", assessment: false },
  { key: "hearing_support", label: "Hearing access support", assessment: false },
  { key: "attention_support", label: "Attention and focus support", assessment: false },
  { key: "language_support", label: "Language or translation support", assessment: true },
  { key: "other", label: "Other documented support", assessment: false },
] as const;

export type AccessibilityProfile = {
  textSize: number;
  lineSpacing: number;
  wideFont: boolean;
  contrast: boolean;
  reducedMotion: boolean;
  focusMode: boolean;
  readingRuler: boolean;
  locale: string;
  ttsPreferred: boolean;
  captionsPreferred: boolean;
  notes: string;
  updatedAt?: string;
};

export type LanguagePreference = {
  locale: string;
  readingLanguage: string;
  translationSupport: boolean;
  captionsRequested: boolean;
  plainLanguage: boolean;
  notes: string;
};

export type ReadingPlan = {
  dailyMinutes: number;
  format: "text" | "audio" | "print" | "mixed";
  goal: string;
  notes: string;
  active: boolean;
};

export type FocusSetting = {
  focusMinutes: number;
  breakMinutes: number;
  quietNotifications: boolean;
  hideSidebar: boolean;
  notes: string;
};

export const DEFAULT_PROFILE: AccessibilityProfile = {
  textSize: 100,
  lineSpacing: 1.65,
  wideFont: false,
  contrast: false,
  reducedMotion: false,
  focusMode: false,
  readingRuler: false,
  locale: "en",
  ttsPreferred: false,
  captionsPreferred: false,
  notes: "",
};

export const DEFAULT_LANGUAGE: LanguagePreference = {
  locale: "en",
  readingLanguage: "en",
  translationSupport: false,
  captionsRequested: false,
  plainLanguage: false,
  notes: "",
};

export const DEFAULT_READING_PLAN: ReadingPlan = {
  dailyMinutes: 20,
  format: "mixed",
  goal: "Read a little every school day",
  notes: "",
  active: true,
};

export const DEFAULT_FOCUS: FocusSetting = {
  focusMinutes: 25,
  breakMinutes: 5,
  quietNotifications: true,
  hideSidebar: false,
  notes: "",
};

export function parseJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function languageByCode(code: string) {
  return ACCESSIBILITY_LANGUAGES.find((language) => language.code === code) || ACCESSIBILITY_LANGUAGES[0];
}

export function isRtl(code: string): boolean {
  return languageByCode(code).direction === "rtl";
}

export function profileFromMeta(value: string | null | undefined, fallbackLocale: string): AccessibilityProfile {
  const meta = parseJsonObject(value);
  const locale = languageByCode(String(meta.locale || fallbackLocale || "en")).code;
  return {
    textSize: Math.max(90, Math.min(140, Number(meta.text_size) || 100)),
    lineSpacing: Math.max(1.3, Math.min(2.3, Number(meta.line_spacing) || 1.65)),
    wideFont: meta.wide_font === true,
    contrast: meta.contrast === true,
    reducedMotion: meta.reduced_motion === true,
    focusMode: meta.focus_mode === true,
    readingRuler: meta.reading_ruler === true,
    locale,
    ttsPreferred: meta.tts_preferred === true,
    captionsPreferred: meta.captions_preferred === true,
    notes: typeof meta.notes === "string" ? meta.notes.slice(0, 1000) : "",
    updatedAt: typeof meta.updated_at === "string" ? meta.updated_at : undefined,
  };
}

export function languageFromMeta(value: string | null | undefined, fallbackLocale: string): LanguagePreference {
  const meta = parseJsonObject(value);
  return {
    locale: languageByCode(String(meta.locale || fallbackLocale || "en")).code,
    readingLanguage: languageByCode(String(meta.reading_language || meta.locale || fallbackLocale || "en")).code,
    translationSupport: meta.translation_support === true,
    captionsRequested: meta.captions_requested === true,
    plainLanguage: meta.plain_language === true,
    notes: typeof meta.notes === "string" ? meta.notes.slice(0, 1000) : "",
  };
}

export function readingPlanFromMeta(value: string | null | undefined): ReadingPlan {
  const meta = parseJsonObject(value);
  const format = ["text", "audio", "print", "mixed"].includes(String(meta.format)) ? String(meta.format) as ReadingPlan["format"] : "mixed";
  return {
    dailyMinutes: Math.max(5, Math.min(120, Number(meta.daily_minutes) || 20)),
    format,
    goal: typeof meta.goal === "string" ? meta.goal.slice(0, 300) : DEFAULT_READING_PLAN.goal,
    notes: typeof meta.notes === "string" ? meta.notes.slice(0, 1000) : "",
    active: meta.active !== false,
  };
}

export function focusFromMeta(value: string | null | undefined): FocusSetting {
  const meta = parseJsonObject(value);
  return {
    focusMinutes: Math.max(10, Math.min(90, Number(meta.focus_minutes) || 25)),
    breakMinutes: Math.max(1, Math.min(30, Number(meta.break_minutes) || 5)),
    quietNotifications: meta.quiet_notifications !== false,
    hideSidebar: meta.hide_sidebar === true,
    notes: typeof meta.notes === "string" ? meta.notes.slice(0, 1000) : "",
  };
}

export function accommodationType(key: string) {
  return ACCOMMODATION_TYPES.find((type) => type.key === key) || ACCOMMODATION_TYPES[ACCOMMODATION_TYPES.length - 1];
}
