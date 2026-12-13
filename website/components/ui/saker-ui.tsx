"use client";

import type { ButtonHTMLAttributes, HTMLAttributes, LabelHTMLAttributes } from "react";

type SakerTone = "primary" | "secondary" | "danger" | "success" | "ghost";

function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";

export function SakerButton({
  className,
  tone = "secondary",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: SakerTone;
}) {
  const toneClass =
    tone === "primary"
      ? "border-blue-400/40 bg-blue-500 text-white hover:bg-blue-400"
      : tone === "danger"
        ? "border-red-400/35 bg-red-500/15 text-red-100 hover:bg-red-500/25"
        : tone === "success"
          ? "border-emerald-400/35 bg-emerald-400/12 text-emerald-100 hover:bg-emerald-400/20"
          : tone === "ghost"
            ? "border-transparent bg-transparent text-zinc-400 hover:bg-white/5 hover:text-white"
            : "border-white/10 bg-white/[0.04] text-zinc-100 hover:bg-white/10";

  return (
    <button
      {...props}
      className={cx(
        "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60",
        focusRing,
        toneClass,
        className,
      )}
    />
  );
}

export function SakerIconButton({
  className,
  tone = "secondary",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: SakerTone;
}) {
  return (
    <SakerButton
      {...props}
      tone={tone}
      className={cx("size-10 shrink-0 px-0", className)}
    />
  );
}

export function SakerPanel({
  className,
  ...props
}: HTMLAttributes<HTMLElement>) {
  return (
    <section
      {...props}
      className={cx("rounded-lg border border-white/10 bg-white/[0.03]", className)}
    />
  );
}

export function SakerDialogPanel({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      className={cx(
        "w-full rounded-lg border border-white/10 bg-[#0b0f14] shadow-2xl shadow-black/50",
        className,
      )}
    />
  );
}

export function SakerFieldLabel({
  className,
  ...props
}: LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label
      {...props}
      className={cx("block min-w-0 text-xs font-semibold uppercase text-zinc-500", className)}
    />
  );
}

export function sakerInputClass(className?: string) {
  return cx(
    "min-h-10 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white placeholder:text-zinc-600",
    focusRing,
    className,
  );
}

export function SakerStatusPill({
  className,
  tone = "secondary",
  ...props
}: HTMLAttributes<HTMLSpanElement> & {
  tone?: SakerTone;
}) {
  const toneClass =
    tone === "primary"
      ? "border-blue-400/30 bg-blue-400/10 text-blue-200"
      : tone === "danger"
        ? "border-red-400/30 bg-red-400/10 text-red-200"
        : tone === "success"
          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
          : "border-white/10 bg-white/[0.04] text-zinc-400";

  return (
    <span
      {...props}
      className={cx(
        "inline-flex min-h-7 items-center rounded-md border px-2 text-xs font-semibold uppercase",
        toneClass,
        className,
      )}
    />
  );
}
