import type { SessionUser } from "@/lib/auth";

export const GAME_MODES = ["individual", "team"] as const;
export const GAME_STATUSES = ["draft", "published", "archived", "hidden"] as const;
export const PUZZLE_SOURCES = ["quiz", "study"] as const;
export const TOURNAMENT_FORMATS = ["individual", "team"] as const;

export type GameAccessibility = {
  large_text?: boolean;
  high_contrast?: boolean;
  reduce_motion?: boolean;
  extra_time?: boolean;
};

export type GameMeta = {
  quiz_id?: string;
  class_id?: string | null;
  subject?: string;
  mode?: (typeof GAME_MODES)[number];
  seconds_per_question?: number;
  question_limit?: number;
  instructions?: string;
  accessibility?: GameAccessibility;
  version?: number;
  hidden_reason?: string;
  created_by?: string;
};

export type PuzzlePair = { id: string; left: string; right: string };

export type PuzzleMeta = {
  source_type?: (typeof PUZZLE_SOURCES)[number];
  source_id?: string;
  source_title?: string;
  class_id?: string | null;
  subject?: string;
  pairs?: PuzzlePair[];
  time_limit_sec?: number;
  accessibility?: GameAccessibility;
  version?: number;
  created_by?: string;
};

export type TournamentMeta = {
  quiz_id?: string;
  class_id?: string | null;
  format?: (typeof TOURNAMENT_FORMATS)[number];
  rounds?: number;
  starts_at?: string;
  participants?: string[];
  room_ids?: string[];
  results?: Array<{ user_id: string; name: string; score: number; rooms: number }>;
  created_by?: string;
};

export type GameRecord = {
  id: string;
  school_id: string;
  app: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
};

export function parseGameMeta<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

export function clean(value: unknown, max = 500): string {
  return String(value ?? "").trim().slice(0, max);
}

export function accessibilityFrom(formData: FormData): GameAccessibility {
  return {
    large_text: !!formData.get("large_text"),
    high_contrast: !!formData.get("high_contrast"),
    reduce_motion: !!formData.get("reduce_motion"),
    extra_time: !!formData.get("extra_time"),
  };
}

export function canManageGame(user: SessionUser, record: GameRecord): boolean {
  return record.school_id === user.school_id && (record.owner_id === user.id || ["admin", "principal"].includes(user.role));
}

export function isPublishedGame(record: GameRecord): boolean {
  return record.status === "published";
}

export function shuffle<T>(values: T[]): T[] {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function questionOptions(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}
