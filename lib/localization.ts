export const LOCALIZATION_LOCALES = [
  "en", "es", "fr", "de", "pt", "ar", "zh", "ja", "hi", "ko", "it", "nl", "ru", "tr", "vi", "id", "pl", "uk", "bn", "ur",
] as const;

export const TIME_ZONE_OPTIONS = [
  "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Toronto",
  "America/Mexico_City", "America/Sao_Paulo", "Europe/London", "Europe/Paris", "Europe/Berlin",
  "Europe/Madrid", "Europe/Rome", "Africa/Cairo", "Africa/Lagos", "Asia/Jerusalem", "Asia/Dubai",
  "Asia/Kolkata", "Asia/Shanghai", "Asia/Tokyo", "Asia/Seoul", "Australia/Sydney", "Pacific/Auckland", "Etc/UTC",
] as const;

export const CALENDAR_SYSTEMS = ["gregorian", "buddhist", "islamic", "hebrew", "japanese"] as const;
export const DATE_FORMATS = ["MDY", "DMY", "YMD"] as const;
export const NUMBER_FORMATS = ["us", "eu", "space"] as const;
export const GRADE_SCALES = ["A-F", "percentage", "1-4", "IB"] as const;

export type LocalizationPreference = {
  locale: string;
  timeZone: string;
  dateFormat: (typeof DATE_FORMATS)[number];
  numberFormat: (typeof NUMBER_FORMATS)[number];
  calendarSystem: (typeof CALENDAR_SYSTEMS)[number];
  firstDayOfWeek: 0 | 1;
  gradeScale: (typeof GRADE_SCALES)[number];
  updatedAt?: string;
};

export const DEFAULT_LOCALIZATION: LocalizationPreference = {
  locale: "en",
  timeZone: "America/New_York",
  dateFormat: "MDY",
  numberFormat: "us",
  calendarSystem: "gregorian",
  firstDayOfWeek: 0,
  gradeScale: "A-F",
};

export function supportedTimeZones(): string[] {
  try {
    return typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  } catch {
    return [];
  }
}

export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function localizationFromMeta(
  value: string | null | undefined,
  fallbackLocale = "en",
  fallbackTimeZone = "America/New_York"
): LocalizationPreference {
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(value || "{}") as Record<string, unknown>; } catch {}
  const locale = typeof meta.locale === "string" && (LOCALIZATION_LOCALES as readonly string[]).includes(meta.locale)
    ? meta.locale : (LOCALIZATION_LOCALES as readonly string[]).includes(fallbackLocale) ? fallbackLocale : "en";
  const timeZone = typeof meta.time_zone === "string" && isValidTimeZone(meta.time_zone)
    ? meta.time_zone : isValidTimeZone(fallbackTimeZone) ? fallbackTimeZone : DEFAULT_LOCALIZATION.timeZone;
  return {
    locale,
    timeZone,
    dateFormat: (DATE_FORMATS as readonly string[]).includes(String(meta.date_format)) ? meta.date_format as LocalizationPreference["dateFormat"] : "MDY",
    numberFormat: (NUMBER_FORMATS as readonly string[]).includes(String(meta.number_format)) ? meta.number_format as LocalizationPreference["numberFormat"] : "us",
    calendarSystem: (CALENDAR_SYSTEMS as readonly string[]).includes(String(meta.calendar_system)) ? meta.calendar_system as LocalizationPreference["calendarSystem"] : "gregorian",
    firstDayOfWeek: Number(meta.first_day_of_week) === 1 ? 1 : 0,
    gradeScale: (GRADE_SCALES as readonly string[]).includes(String(meta.grade_scale)) ? meta.grade_scale as LocalizationPreference["gradeScale"] : "A-F",
    updatedAt: typeof meta.updated_at === "string" ? meta.updated_at : undefined,
  };
}

export function metaFromLocalization(pref: LocalizationPreference): Record<string, unknown> {
  return {
    locale: pref.locale,
    time_zone: pref.timeZone,
    date_format: pref.dateFormat,
    number_format: pref.numberFormat,
    calendar_system: pref.calendarSystem,
    first_day_of_week: pref.firstDayOfWeek,
    grade_scale: pref.gradeScale,
    updated_at: new Date().toISOString(),
  };
}

/** Format a date in the user's locale, time zone and calendar. Falls back safely. */
export function formatLocalizedDate(
  value: string | Date | null | undefined,
  pref: LocalizationPreference,
  options?: Intl.DateTimeFormatOptions
): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const base: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric", timeZone: pref.timeZone, ...options };
  const dateOnly = !options?.hour && !options?.minute && !options?.weekday;
  try {
    const localized = { ...base, calendar: pref.calendarSystem } as Intl.DateTimeFormatOptions;
    const formatter = new Intl.DateTimeFormat(pref.locale, localized);
    if (!dateOnly) return formatter.format(date);
    const parts = formatter.formatToParts(date);
    const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
    const year = part("year");
    const month = part("month");
    const day = part("day");
    if (!year || !month || !day) return formatter.format(date);
    if (pref.dateFormat === "YMD") return `${year} ${month} ${day}`;
    if (pref.dateFormat === "DMY") return `${day} ${month} ${year}`;
    return `${month} ${day}, ${year}`;
  } catch {
    try { return new Intl.DateTimeFormat(pref.locale, base).format(date); }
    catch { return new Intl.DateTimeFormat("en-US", base).format(date); }
  }
}

export function formatLocalizedDateTime(value: string | Date | null | undefined, pref: LocalizationPreference): string {
  return formatLocalizedDate(value, pref, { hour: "numeric", minute: "2-digit" });
}

/** Format a number with the selected grouping and decimal separators. */
export function formatLocalizedNumber(value: number, pref: LocalizationPreference, digits = 2): string {
  if (!Number.isFinite(value)) return "—";
  const fixed = value.toFixed(Math.max(0, Math.min(6, digits)));
  const [whole, fraction] = fixed.split(".");
  const group = pref.numberFormat === "eu" ? "." : pref.numberFormat === "space" ? " " : ",";
  const decimal = pref.numberFormat === "us" ? "." : ",";
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return fraction && Number(fraction) !== 0 ? `${grouped}${decimal}${fraction}` : grouped;
}

export function dateOrderLabel(pref: LocalizationPreference): string {
  return pref.dateFormat === "DMY" ? "Day / month / year" : pref.dateFormat === "YMD" ? "Year / month / day" : "Month / day / year";
}

export function timeZoneLabel(value: string): string {
  return value.replaceAll("_", " ").replace("Etc/", "");
}

export function localeLabel(value: string): string {
  try { return new Intl.DisplayNames([value], { type: "language" }).of(value) || value.toUpperCase(); }
  catch { return value.toUpperCase(); }
}
