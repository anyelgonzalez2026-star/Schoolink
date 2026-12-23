export type MeetingMeta = {
  pinned?: boolean;
  labels?: string[];
  shared_with?: string[];
  review?: { status: string; note: string; by: string; at: string } | null;
  created_by?: string;
  updated_by?: string;
  scheduled_for?: string;
  duration_min?: number;
  provider_state?: string;
  archived?: boolean;
};

export type MeetingTopic = {
  key: string;
  app: string;
  label: string;
  short: string;
  hint: string;
  verbs: string[];
};

export const MEETING_TOPICS: MeetingTopic[] = [
  {
    key: "scheduling",
    app: "meeting_sched",
    label: "Meeting Scheduling",
    short: "Scheduling",
    hint: "Times, rooms and agenda for class and staff meetings.",
    verbs: ["Edit", "View", "Search", "Organize", "Notify", "Review"],
  },
  {
    key: "virtual",
    app: "meeting_virtual",
    label: "Virtual Classrooms",
    short: "Virtual rooms",
    hint: "Room rules, waiting-room policy and join instructions.",
    verbs: ["Edit", "View", "Search", "Organize", "Share", "Notify", "Review", "History", "Report"],
  },
  {
    key: "participant",
    app: "meeting_participant_controls",
    label: "Participant Controls",
    short: "Participant rules",
    hint: "Who may mute, present, record or remove a participant.",
    verbs: ["Share"],
  },
  {
    key: "av",
    app: "meeting_av",
    label: "Audio And Video Settings",
    short: "Audio and video",
    hint: "Device checks, background policy and audio defaults.",
    verbs: ["Create", "Edit", "View", "Search", "Organize", "Share", "Notify", "Review", "History", "Report"],
  },
  {
    key: "screen",
    app: "meeting_screen",
    label: "Screen Sharing",
    short: "Screen share",
    hint: "Sharing rules, presenter order and window limits.",
    verbs: ["Create", "Edit", "View", "Search", "Organize", "Share", "Notify", "Review", "History", "Report"],
  },
  {
    key: "captions",
    app: "meeting_captions",
    label: "Captions And Accessibility",
    short: "Captions",
    hint: "Caption requests, language needs and accessibility support.",
    verbs: ["Create", "Edit", "View", "Search", "Organize", "Share", "Notify", "Review", "History", "Report"],
  },
  {
    key: "breakout",
    app: "meeting_breakout",
    label: "Breakout Spaces",
    short: "Breakouts",
    hint: "Room lists, group sizes and return times.",
    verbs: ["View", "Share"],
  },
  {
    key: "chat",
    app: "meeting_chat",
    label: "Meeting Chat",
    short: "Chat rules",
    hint: "Chat policy, moderation and saved questions.",
    verbs: ["Share"],
  },
];

export const PROVIDER_STATES = [
  "in-app room only",
  "provider not configured",
  "recording not available",
  "live captions not available",
];

export function topicByKey(key: string | undefined | null): MeetingTopic | undefined {
  return MEETING_TOPICS.find((topic) => topic.key === key);
}

export function parseMeetingMeta(value: string | null | undefined): MeetingMeta {
  try {
    const parsed = JSON.parse(value || "{}") as MeetingMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function labelsFrom(value: unknown): string[] {
  return String(value || "")
    .split(",")
    .map((label) => label.trim().slice(0, 30))
    .filter(Boolean)
    .slice(0, 8);
}

export function meetingPath(key: string, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({ topic: key, ...extra });
  return `/meetings/workspace?${params.toString()}`;
}
