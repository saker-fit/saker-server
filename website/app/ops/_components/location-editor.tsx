"use client";

import { useState } from "react";

function serializeInitialText(initialValue: unknown) {
  if (typeof initialValue === "string") {
    const trimmed = initialValue.trim();
    if (!trimmed) return "";

    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const city = typeof parsed.city === "string" ? parsed.city : "";
        const state = typeof parsed.state === "string" ? parsed.state : "";
        const country = typeof parsed.country === "string" ? parsed.country : "";
        const second = state || country;
        return [city, second].filter(Boolean).join(", ");
      } catch {
        return trimmed;
      }
    }

    return trimmed;
  }

  if (initialValue && typeof initialValue === "object") {
    const parsed = initialValue as Record<string, unknown>;
    const city = typeof parsed.city === "string" ? parsed.city : "";
    const state = typeof parsed.state === "string" ? parsed.state : "";
    const country = typeof parsed.country === "string" ? parsed.country : "";
    const second = state || country;
    return [city, second].filter(Boolean).join(", ");
  }

  return "";
}

export default function LocationEditor({ initialValue }: { initialValue?: unknown }) {
  const [value, setValue] = useState(() => serializeInitialText(initialValue));

  return (
    <div className="space-y-2">
      <input
        type="text"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder="Phoenix, AZ"
        className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
      />
      <p className="text-xs text-builder-muted">
        Human-readable location used for admin editing and passport metadata.
      </p>

      <input type="hidden" name="location_mode" value="text" />
      <input type="hidden" name="location_text" value={value} />
      <input type="hidden" name="location_json" value="" />
    </div>
  );
}
