import { ImageResponse } from "next/og";

import { loadSharedEvent, sharedEventDate } from "@/lib/share/shared-event";

export const alt = "A race shared from Saker";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Keeps a very long race name inside the picture. */
function shorten(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1).trimEnd()}…`;
}

/** The preview picture for a shared race link: the race's name, date and place. */
export default async function EventPreviewImage({ params }: { params: Promise<{ id: string }> }) {
  const event = await loadSharedEvent((await params).id);
  const title = event ? shorten(event.name, 90) : "An event shared from Saker";
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 72,
          color: "#ffffff",
          backgroundColor: "#0f172a",
          borderBottom: "16px solid #3c83f6",
        }}
      >
        <div style={{ display: "flex", fontSize: 34, color: "#94a3b8" }}>Event Passport</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: title.length > 45 ? 64 : 84, lineHeight: 1.1 }}>{title}</div>
          {event ? (
            <div style={{ display: "flex", marginTop: 32, fontSize: 40, color: "#cbd5e1" }}>{sharedEventDate(event)}</div>
          ) : null}
          {event?.place ? (
            <div style={{ display: "flex", marginTop: 10, fontSize: 40, color: "#cbd5e1" }}>{shorten(event.place, 60)}</div>
          ) : null}
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 34 }}>
          <div style={{ display: "flex" }}>Saker</div>
          <div style={{ display: "flex", color: "#94a3b8" }}>saker.fit</div>
        </div>
      </div>
    ),
    {
      ...size,
      // A named race rarely changes; the general picture may only mean the
      // lookup failed, so it is not kept.
      headers: { "Cache-Control": event ? "public, max-age=3600, s-maxage=86400" : "no-store" },
    },
  );
}
