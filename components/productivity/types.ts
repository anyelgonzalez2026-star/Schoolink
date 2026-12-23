export type SlideInput = {
  id?: string;
  title: string;
  body: string;
  notes: string;
  layout: string;
  bg?: string | null;
};

export type StudioElement = {
  id: string;
  type: "text" | "rect" | "circle";
  x: number; y: number; w: number; h: number;
  text?: string; color: string; bg?: string; fontSize?: number; fontWeight?: number; radius?: number;
};

export type StudioData = {
  width: number; height: number; background: string; elements: StudioElement[];
};

export type BoardStroke = {
  color: string; size: number; erase?: boolean; points: Array<[number, number]>;
};

export type BoardData = { strokes: BoardStroke[]; background?: string };

export const SLIDE_THEMES: Record<string, { bg: string; fg: string; accent: string }> = {
  ocean: { bg: "#0b1b33", fg: "#ffffff", accent: "#60a5fa" },
  forest: { bg: "#0d2b23", fg: "#f0fdf4", accent: "#6ee7b7" },
  plum: { bg: "#2a103f", fg: "#faf5ff", accent: "#d8b4fe" },
  sunset: { bg: "#3a1414", fg: "#fff7ed", accent: "#fdba74" },
  graphite: { bg: "#1c222b", fg: "#f1f5f9", accent: "#94a3b8" },
  paper: { bg: "#fbf7ee", fg: "#1f2937", accent: "#b45309" },
};
