"use client";

import { Check, Download, LoaderCircle, Share2, X } from "lucide-react";
import { useState } from "react";

const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";

export default function AthleteCardExportButton({
  levelAvailable = false,
}: {
  levelAvailable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [includeExactPerformances, setIncludeExactPerformances] = useState(false);
  const [includeHeartRate, setIncludeHeartRate] = useState(false);
  const [includeBodyweight, setIncludeBodyweight] = useState(false);
  const [includeLevel, setIncludeLevel] = useState(true);

  async function exportCard() {
    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/performance/athlete-card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          includeExactPerformances,
          includeHeartRate,
          includeBodyweight,
          includeLevel: levelAvailable && includeLevel,
        }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.message ?? "The Athlete Card could not be generated.");
      }
      const png = await response.blob();
      if (png.type !== "image/png") {
        throw new Error("The Athlete Card response was not a PNG.");
      }
      const file = new File([png], "saker-athlete-card.png", {
        type: "image/png",
      });
      if (
        navigator.share &&
        navigator.canShare?.({ files: [file] })
      ) {
        await navigator.share({
          files: [file],
          title: "My Saker Athlete Card",
          text: "Train normally. Your real performance builds your athlete.",
        });
        setMessage("Athlete Card shared.");
      } else {
        const downloadUrl = URL.createObjectURL(png);
        const anchor = document.createElement("a");
        anchor.href = downloadUrl;
        anchor.download = file.name;
        anchor.click();
        URL.revokeObjectURL(downloadUrl);
        setMessage("Athlete Card downloaded.");
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setMessage("Sharing cancelled.");
      } else {
        setMessage(
          error instanceof Error
            ? error.message
            : "The Athlete Card could not be generated.",
        );
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-400 ${focusRing}`}
      >
        <Share2 className="size-4" aria-hidden="true" />
        Share Athlete Card
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-[90] grid place-items-center bg-black/70 p-4 backdrop-blur-sm"
          role="presentation"
          onClick={() => !pending && setOpen(false)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="athlete-card-export-title"
            className="w-full max-w-lg rounded-xl border border-white/10 bg-[#0b0f14] p-5 shadow-2xl shadow-black/50"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="athlete-card-export-title"
                  className="text-lg font-semibold text-white"
                >
                  Share Athlete Card
                </h2>
                <p className="mt-1 text-sm leading-6 text-zinc-400">
                  Attributes, confidence, and trends are included by default.
                  Sensitive metrics stay off unless you choose them.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                disabled={pending}
                onClick={() => setOpen(false)}
                className={`grid size-9 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white ${focusRing}`}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-5 space-y-2">
              {[
                ...(levelAvailable
                  ? [
                      {
                        checked: includeLevel,
                        setChecked: setIncludeLevel,
                        label: "Saker Level and title",
                      },
                    ]
                  : []),
                {
                  checked: includeExactPerformances,
                  setChecked: setIncludeExactPerformances,
                  label: "Exact run and lift performances",
                },
                {
                  checked: includeHeartRate,
                  setChecked: setIncludeHeartRate,
                  label: "Heart-rate summary",
                },
                {
                  checked: includeBodyweight,
                  setChecked: setIncludeBodyweight,
                  label: "Bodyweight",
                },
              ].map((option) => (
                <label
                  key={option.label}
                  className="flex cursor-pointer items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] p-3 text-sm text-zinc-200"
                >
                  <input
                    type="checkbox"
                    checked={option.checked}
                    onChange={(event) => option.setChecked(event.target.checked)}
                    className="size-4 accent-blue-500"
                  />
                  {option.label}
                </label>
              ))}
            </div>

            {message ? (
              <p className="mt-4 text-sm text-zinc-300" role="status">
                {message}
              </p>
            ) : null}

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={pending}
                onClick={exportCard}
                className={`inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-500 px-4 text-sm font-semibold text-white hover:bg-blue-400 disabled:cursor-wait disabled:opacity-70 ${focusRing}`}
              >
                {pending ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                ) : typeof navigator !== "undefined" && navigator.share ? (
                  <Share2 className="size-4" aria-hidden="true" />
                ) : (
                  <Download className="size-4" aria-hidden="true" />
                )}
                {pending ? "Generating..." : "Create PNG"}
              </button>
              <span className="inline-flex items-center gap-1 text-xs text-zinc-500">
                <Check className="size-3.5 text-emerald-300" aria-hidden="true" />
                No public link or stored image
              </span>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
