/**
 * Google requests used this calendar month, kept in a small local file
 * (.google-usage.json), so the monthly cap holds across runs: a person (or
 * Claude) running ten searches in an afternoon can't drift past Google's free
 * allowance without noticing. Every request is counted BEFORE it is sent.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const monthOf = (now: Date) => now.toISOString().slice(0, 7);

function read(path: string): Record<string, number> {
  try {
    const v = JSON.parse(readFileSync(path, "utf8"));
    return v && typeof v === "object" ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function usedThisMonth(path: string, now = new Date()): number {
  return read(path)[monthOf(now)] ?? 0;
}

/** Counts one request; false (and nothing counted) when the month's cap is reached. */
export function takeRequest(path: string, monthlyCap: number, now = new Date()): boolean {
  const all = read(path);
  const month = monthOf(now);
  const used = all[month] ?? 0;
  if (used >= monthlyCap) return false;
  mkdirSync(dirname(path) || ".", { recursive: true });
  writeFileSync(path, JSON.stringify({ ...all, [month]: used + 1 }, null, 2) + "\n");
  return true;
}
