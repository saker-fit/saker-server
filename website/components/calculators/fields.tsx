"use client";

import { useId, type ReactNode } from "react";

const boxClass =
  "h-12 w-full rounded-lg border border-border-dark bg-background-dark px-3 text-white outline-none transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/40 aria-[invalid=true]:border-rose-400";

/** A labelled number or time box. It keeps what was typed; the page decides what it means. */
export function TextField({
  label,
  value,
  onChange,
  suffix,
  hint,
  error,
  inputMode = "decimal",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  suffix?: string;
  hint?: string;
  error?: string | null;
  inputMode?: "decimal" | "numeric" | "text";
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-200">{label}</label>
      <div className="relative">
        <input
          id={id}
          type="text"
          inputMode={inputMode}
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? `${id}-note` : undefined}
          className={`${boxClass} ${suffix ? "pr-12" : ""}`}
        />
        {suffix ? (
          <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-slate-400">{suffix}</span>
        ) : null}
      </div>
      {note ? <p id={`${id}-note`} className={`mt-1.5 text-sm ${error ? "text-rose-300" : "text-slate-400"}`}>{note}</p> : null}
    </div>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: NoInfer<T>) => void;
  options: readonly { value: NoInfer<T>; label: string }[];
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-200">{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value as T)} className={boxClass}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </div>
  );
}

/** A small set of choices shown side by side. */
export function Choice<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: NoInfer<T>) => void;
  options: readonly { value: NoInfer<T>; label: string }[];
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-slate-200">{label}</legend>
      <div className="flex rounded-lg border border-border-dark bg-background-dark p-1">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex min-h-10 flex-1 cursor-pointer items-center justify-center rounded-md px-3 text-center text-sm font-medium text-slate-300 transition-colors hover:text-white has-[:checked]:bg-primary has-[:checked]:text-white has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-white/60"
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Inputs on one side, the answer on the other; stacked on a phone. */
export function CalculatorLayout({ inputs, result }: { inputs: ReactNode; result: ReactNode }) {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
      <div className="h-fit space-y-5 rounded-2xl border border-border-dark bg-surface-dark/40 p-5 sm:p-6">{inputs}</div>
      <div className="rounded-2xl border border-primary/30 bg-primary/[0.06] p-5 sm:p-6">{result}</div>
    </div>
  );
}

/** The main answer. Read out when it changes. */
export function Answer({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div role="status">
      <p className="text-sm font-medium text-slate-300">{label}</p>
      <p className="mt-1 text-4xl font-bold tabular-nums text-white sm:text-5xl">{value}</p>
      {detail ? <p className="mt-2 text-sm leading-6 text-slate-300">{detail}</p> : null}
    </div>
  );
}

export function Prompt({ children }: { children: ReactNode }) {
  return <p role="status" className="text-base leading-7 text-slate-300">{children}</p>;
}

/** A plain two-or-more column table. The first column is the row's label. */
export function ResultTable({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  return (
    <table className="mt-6 w-full border-collapse text-left text-sm">
      <caption className="mb-2 text-left text-sm font-medium text-slate-300">{caption}</caption>
      <thead>
        <tr className="border-b border-border-dark text-slate-400">
          {head.map((cell) => <th key={cell} scope="col" className="py-2 pr-3 font-medium">{cell}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row[0]} className="border-b border-white/5 tabular-nums">
            {row.map((cell, index) =>
              index === 0
                ? <th key={head[index]} scope="row" className="py-2 pr-3 font-medium text-slate-200">{cell}</th>
                : <td key={head[index]} className="py-2 pr-3 text-white">{cell}</td>,
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A typed number, or null. Accepts a comma as the decimal point. */
export function toNumber(text: string): number | null {
  const clean = text.trim().replace(",", ".");
  return /^\d+(\.\d*)?$|^\.\d+$/.test(clean) ? Number(clean) : null;
}

/** Up to `digits` decimals, without trailing zeros. */
export function tidy(value: number, digits = 1): string {
  return String(Number(value.toFixed(digits)));
}
