"use client";

import React from "react";
import { cn } from "@/lib/utils";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "success" | "danger" | "warning";
export type ButtonSize = "sm" | "md" | "icon";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  className,
  variant = "primary",
  size = "md",
  type = "button",
  ...props
}: ButtonProps) {
  const variants: Record<ButtonVariant, string> = {
    primary:
      "bg-[var(--accent)] text-[var(--accent-fg)] border-transparent hover:opacity-90",
    secondary:
      "bg-[var(--surface)] text-[var(--text)] border-[var(--border-strong)] hover:bg-[var(--card-hover)] hover:border-[var(--accent)]",
    ghost:
      "bg-transparent text-[var(--text-secondary)] border-transparent hover:bg-[var(--surface)] hover:text-[var(--text)]",
    success: "bg-[var(--ok)] text-[#052e16] border-transparent hover:opacity-90",
    danger: "bg-[var(--err)] text-white border-transparent hover:opacity-90",
    warning: "bg-[var(--warn)] text-[#451a03] border-transparent hover:opacity-90",
  };

  const sizes: Record<ButtonSize, string> = {
    sm: "h-8 px-2.5 text-xs rounded-md",
    md: "h-9 px-3.5 text-[13px] rounded-lg",
    icon: "h-8 w-8 p-0 rounded-lg",
  };

  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 border font-semibold whitespace-nowrap transition-all cursor-pointer active:translate-y-px disabled:opacity-50 disabled:cursor-not-allowed",
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    />
  );
}

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <section
      className={cn(
        "rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 shadow-sm",
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("mb-3.5 flex flex-wrap items-center justify-between gap-3", className)}
      {...props}
    />
  );
}

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2
      className={cn("m-0 flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]", className)}
      {...props}
    />
  );
}

export function Input({ className, ...props }: React.ComponentPropsWithRef<"input">) {
  return (
    <input
      className={cn(
        "h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] text-[var(--text)] placeholder:text-[var(--muted)] transition-colors focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)]",
        className,
      )}
      {...props}
    />
  );
}

export function Select({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] text-[var(--text)] transition-colors focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)]",
        className,
      )}
      {...props}
    />
  );
}

export function Textarea({
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-3 font-mono text-xs leading-relaxed text-[var(--text)] placeholder:text-[var(--muted)] transition-colors focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)]",
        className,
      )}
      {...props}
    />
  );
}

const OK_STATUSES = new Set(["SUCCEEDED", "APPROVED", "CLOSED", "ALLOW", "ALLOWED", "OK", "CONNECTED"]);
const WARN_STATUSES = new Set([
  "PENDING_APPROVAL",
  "PENDING",
  "HALF_OPEN",
  "QUEUED",
  "RUNNING",
  "REQUIRE_APPROVAL",
  "LAZY",
]);
const ERR_STATUSES = new Set([
  "FAILED",
  "REJECTED",
  "EXPIRED",
  "OPEN",
  "DENY",
  "DENIED",
  "ERROR",
  "BLOCKED",
  "LOOP_DETECTED",
]);

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const key = status.toUpperCase();
  let tone = "bg-[var(--surface)] text-[var(--text-secondary)] border-[var(--border)]";
  if (OK_STATUSES.has(key)) {
    tone = "bg-[var(--ok-bg)] text-[var(--ok-text)] border-emerald-500/30";
  } else if (WARN_STATUSES.has(key)) {
    tone = "bg-[var(--warn-bg)] text-[var(--warn-text)] border-amber-500/35";
  } else if (ERR_STATUSES.has(key)) {
    tone = "bg-[var(--err-bg)] text-[var(--err-text)] border-red-500/35";
  }

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-wide whitespace-nowrap",
        tone,
        className,
      )}
    >
      {status}
    </span>
  );
}

export function CopyableId({
  value,
  label,
  onCopy,
}: {
  value?: string | null;
  label?: string;
  onCopy: (text: string, label?: string) => void;
}) {
  if (!value) return <span className="text-[var(--muted)]">-</span>;
  return (
    <button
      type="button"
      title={`Click to copy: ${value}`}
      onClick={() => onCopy(value, label)}
      className="cursor-pointer border-b border-dashed border-[var(--border-strong)] bg-transparent p-0 font-mono text-xs text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
    >
      {value.slice(0, 8)}
    </button>
  );
}

export function CodeBlock({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <pre
      className={cn(
        "mt-2 max-h-[420px] overflow-auto rounded-lg border border-[var(--border)] bg-[var(--code-bg)] p-3.5 font-mono text-xs leading-relaxed text-[var(--code-text)] whitespace-pre-wrap break-all",
        className,
      )}
    >
      {children}
    </pre>
  );
}

export function TableShell({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("w-full overflow-x-auto rounded-xl border border-[var(--border)]", className)}>
      <table className="w-full border-collapse text-left text-[13px]">{children}</table>
    </div>
  );
}

export function Th({ className, ...props }: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={cn(
        "border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)] whitespace-nowrap",
        className,
      )}
      {...props}
    />
  );
}

export function Td({ className, ...props }: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td
      className={cn("border-b border-[var(--border)] px-3 py-2.5 align-middle", className)}
      {...props}
    />
  );
}

export function EmptyRow({ colSpan, children }: { colSpan: number; children: React.ReactNode }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-8 text-center text-[13px] text-[var(--muted)]">
        {children}
      </td>
    </tr>
  );
}

export interface ToastItem {
  id: number;
  message: string;
  kind: "info" | "ok" | "warn" | "err";
}

export function ToastStack({ items }: { items: ToastItem[] }) {
  if (!items.length) return null;
  const borderTone: Record<ToastItem["kind"], string> = {
    info: "border-l-[var(--accent)]",
    ok: "border-l-[var(--ok)]",
    warn: "border-l-[var(--warn)]",
    err: "border-l-[var(--err)]",
  };
  return (
    <div className="fixed right-5 bottom-5 z-50 flex max-w-sm flex-col gap-2" aria-live="polite">
      {items.map((t) => (
        <div
          key={t.id}
          className={cn(
            "rounded-xl border border-[var(--border-strong)] border-l-[3px] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-[13px] text-[var(--text)] shadow-lg",
            borderTone[t.kind],
          )}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}
