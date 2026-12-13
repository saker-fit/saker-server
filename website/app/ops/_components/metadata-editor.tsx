"use client";

import { useEffect, useState } from "react";

interface Row {
  key: string;
  value: string;
}

function toRows(data: Record<string, unknown>): Row[] {
  const entries = Object.entries(data);
  if (entries.length === 0) return [{ key: "", value: "" }];
  return entries.map(([key, val]) => ({
    key,
    value:
      Array.isArray(val)
        ? val.join(", ")
        : val != null && typeof val === "object"
          ? JSON.stringify(val)
          : String(val ?? ""),
  }));
}

function rowsToJson(rows: Row[]): string {
  const obj: Record<string, unknown> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (!k) continue;
    const v = row.value.trim();
    if ((v.startsWith("{") && v.endsWith("}")) || (v.startsWith("[") && v.endsWith("]"))) {
      try {
        obj[k] = JSON.parse(v);
        continue;
      } catch {
        // Fall back to string/list parsing below for invalid JSON text.
      }
    }
    if (v.includes(",")) {
      obj[k] = v.split(",").map((s) => s.trim()).filter(Boolean);
    } else {
      obj[k] = v;
    }
  }
  return JSON.stringify(obj);
}

const inputClass =
  "w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text placeholder:text-builder-muted [color-scheme:dark]";

export default function MetadataEditor({
  initialData = {},
}: {
  initialData?: Record<string, unknown>;
}) {
  const [rows, setRows] = useState<Row[]>(() => toRows(initialData));
  const [json, setJson] = useState(() => rowsToJson(toRows(initialData)));

  useEffect(() => {
    setJson(rowsToJson(rows));
  }, [rows]);

  function updateRow(index: number, field: "key" | "value", val: string) {
    setRows((prev) =>
      prev.map((r, i) => (i === index ? { ...r, [field]: val } : r)),
    );
  }

  function removeRow(index: number) {
    setRows((prev) => {
      const next = prev.filter((_, i) => i !== index);
      return next.length === 0 ? [{ key: "", value: "" }] : next;
    });
  }

  function addRow() {
    setRows((prev) => [...prev, { key: "", value: "" }]);
  }

  return (
    <div className="space-y-2">
      {rows.map((row, i) => (
        <div key={i} className="flex items-center gap-2">
          <input
            type="text"
            placeholder="Key (e.g. weight_classes)"
            value={row.key}
            onChange={(e) => updateRow(i, "key", e.target.value)}
            className={inputClass}
          />
          <input
            type="text"
            placeholder="Value (comma-separated for lists)"
            value={row.value}
            onChange={(e) => updateRow(i, "value", e.target.value)}
            className={inputClass}
          />
          <button
            type="button"
            onClick={() => removeRow(i)}
            className="shrink-0 rounded-lg border border-builder-border px-2 py-1.5 text-sm text-builder-muted hover:border-red-500 hover:text-red-400 transition-colors"
            aria-label="Remove field"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={addRow}
        className="rounded-xl border border-dashed border-builder-border px-3 py-1.5 text-xs uppercase tracking-[0.2em] text-builder-muted hover:border-builder-accent hover:text-builder-accent transition-colors"
      >
        + Add field
      </button>
      <input type="hidden" name="metadata" value={json} />
    </div>
  );
}
