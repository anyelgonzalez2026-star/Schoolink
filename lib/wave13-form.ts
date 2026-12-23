/** Shared form parsing used by the wave-13 record workspaces. */

export function cleanText(value: unknown, max = 2000): string {
  return String(value ?? "").trim().slice(0, max);
}

export function checkbox(value: unknown): boolean {
  return value === "on" || value === "true" || value === "1";
}

export function numberIn(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}
