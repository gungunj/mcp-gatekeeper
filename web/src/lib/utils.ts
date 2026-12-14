import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatRelativeTime(iso?: string | null): { rel: string; full: string } {
  if (!iso) return { rel: "-", full: "-" };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { rel: iso, full: iso };
  const diffSec = Math.round((Date.now() - d.getTime()) / 1000);
  let rel = "";
  if (diffSec < 5) rel = "just now";
  else if (diffSec < 60) rel = `${diffSec}s ago`;
  else if (diffSec < 3600) rel = `${Math.floor(diffSec / 60)}m ago`;
  else if (diffSec < 86400) rel = `${Math.floor(diffSec / 3600)}h ago`;
  else rel = d.toLocaleDateString();
  return { rel, full: `${d.toLocaleString()} (${iso})` };
}

export function formatTimeFromEpoch(ms?: number | null): string {
  if (!ms) return "never";
  return new Date(ms).toLocaleTimeString();
}
