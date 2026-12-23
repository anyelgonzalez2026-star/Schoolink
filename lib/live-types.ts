export type LivePerson = {
  user_id: string;
  name: string;
  role: string;
  avatar_color: string;
  hand_raised: number;
};

export type LiveReaction = {
  id: string;
  value: string;
  name: string;
  user_id: string;
  at: number;
};

export const LIVE_REACTIONS = ["👍", "❤️", "😂", "👏", "🎉", "❓"] as const;
