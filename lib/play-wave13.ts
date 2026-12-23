export type PlayKind = "quiz" | "multiplayer" | "creation" | "accessibility" | "moderation" | "progress" | "reporting";

export type PlayVerb = "create" | "edit" | "view" | "search" | "organize" | "share" | "notify" | "review" | "history" | "report";

export type PlayKindDef = {
  kind: PlayKind;
  app: string;
  topic: string;
  label: string;
  verbs: PlayVerb[];
  adminOnly?: boolean;
  hint: string;
};

export const PLAY_KINDS: PlayKindDef[] = [
  { kind: "quiz", app: "game_quiz", topic: "Quiz Games", label: "Quiz game", verbs: ["create", "edit"], hint: "Question set, scoring and timing for a quiz game." },
  { kind: "multiplayer", app: "game_multiplayer", topic: "Multiplayer Sessions", label: "Multiplayer session", verbs: ["create", "view", "organize", "share", "notify", "review"], hint: "Live session settings, teams and join rules." },
  { kind: "creation", app: "game_teacher_create", topic: "Teacher Game Creation", label: "Teacher game", verbs: ["edit", "view", "search", "organize", "share", "notify", "review", "history", "report"], hint: "A teacher-built game draft with its class and audience." },
  { kind: "accessibility", app: "game_accessibility", topic: "Game Accessibility", label: "Accessibility profile", verbs: ["create", "edit", "view", "search", "organize", "share", "notify", "review", "history", "report"], hint: "Text size, motion, colour and input options for a game." },
  { kind: "moderation", app: "game_moderation", topic: "Game Moderation", label: "Moderation rule", verbs: ["create", "edit", "share", "notify"], hint: "Chat and name filters that apply during play." },
  { kind: "progress", app: "game_progress", topic: "Game Progress", label: "Progress checkpoint", verbs: ["create", "edit", "view", "search", "organize", "share", "notify", "review", "history", "report"], hint: "A saved checkpoint for a student or team." },
  { kind: "reporting", app: "game_report", topic: "Game Reporting", label: "Game report", verbs: ["create", "edit", "search", "organize", "share", "notify", "review", "history"], hint: "A saved report definition for game results." },
];

export const PLAY_AUDIENCES = ["staff", "class", "families"] as const;
export const PLAY_MODES = ["solo", "teams", "live"] as const;

export type PlayMeta = {
  kind: PlayKind;
  mode: string;
  audience: string;
  grade: string;
  pinned?: boolean;
  labels?: string[];
  archived_at?: string | null;
  shared_with?: string[];
  notified_at?: string;
  review?: { status: string; note: string; by: string; at: string };
};

export function kindByKey(key: string | undefined | null): PlayKindDef | undefined {
  return PLAY_KINDS.find((item) => item.kind === key);
}

export function kindByApp(app: string): PlayKindDef | undefined {
  return PLAY_KINDS.find((item) => item.app === app);
}

export function parsePlayMeta(raw: string | null | undefined): PlayMeta {
  try {
    const value = JSON.parse(raw || "{}") as Partial<PlayMeta>;
    return {
      kind: (value.kind as PlayKind) || "quiz",
      mode: typeof value.mode === "string" ? value.mode : "solo",
      audience: typeof value.audience === "string" ? value.audience : "staff",
      grade: typeof value.grade === "string" ? value.grade : "",
      pinned: value.pinned === true,
      labels: Array.isArray(value.labels) ? value.labels.filter((x): x is string => typeof x === "string") : [],
      archived_at: typeof value.archived_at === "string" ? value.archived_at : null,
      shared_with: Array.isArray(value.shared_with) ? value.shared_with.filter((x): x is string => typeof x === "string") : [],
      notified_at: typeof value.notified_at === "string" ? value.notified_at : "",
      review: value.review && typeof value.review === "object" ? value.review as PlayMeta["review"] : undefined,
    };
  } catch {
    return { kind: "quiz", mode: "solo", audience: "staff", grade: "" };
  }
}

export function verbLabel(kind: PlayKindDef, verb: PlayVerb): string {
  return `${verb[0].toUpperCase()}${verb.slice(1)} ${kind.topic}`;
}

export function isArchived(meta: PlayMeta): boolean {
  return !!meta.archived_at;
}
