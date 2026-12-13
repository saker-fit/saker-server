"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export type ChartTone = "primary" | "secondary" | "tertiary" | "muted";
export interface ChartSeries {
  key: string;
  label: string;
  kind: "line" | "column" | "dots";
  tone: ChartTone;
  values: Array<number | null>;
}

/**
 * A time-series chart drawn as plain SVG, so it works under the site's CSP
 * (which drops inline style attributes) and renders on the server.
 *
 * - One y-axis. Every series shares the unit given in `unit`.
 * - Pointing at the plot, or focusing it and using the arrow keys, moves a
 *   crosshair; the readout above the plot lists every series at that date.
 * - The same numbers are in the data table under the chart, so nothing is
 *   reachable only by hovering.
 */
export default function TimeSeriesChart({
  title,
  labels,
  bucket = "day",
  series,
  unit,
  decimals = 0,
  reference = null,
  zeroBased = false,
}: {
  title: string;
  labels: string[];
  bucket?: "day" | "week";
  series: ChartSeries[];
  unit: string;
  decimals?: number;
  reference?: { value: number; label: string } | null;
  zeroBased?: boolean;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);
  const tableId = useId();

  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (next > 0) setWidth(Math.max(280, next));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const height = 200;
  const margin = { top: 12, right: reference ? 12 : 10, bottom: 24, left: 46 };
  const plotWidth = Math.max(1, width - margin.left - margin.right);
  const plotHeight = height - margin.top - margin.bottom;
  const count = labels.length;
  const step = plotWidth / Math.max(1, count);

  const scale = useMemo(() => {
    const all = series.flatMap((item) => item.values.filter(isNumber));
    if (reference) all.push(reference.value);
    if (!all.length) return null;
    let low = Math.min(...all);
    let high = Math.max(...all);
    if (zeroBased || series.some((item) => item.kind === "column")) low = Math.min(0, low);
    if (low === high) {
      low -= 1;
      high += 1;
    }
    const tick = niceStep((high - low) / 4);
    const min = zeroBased ? Math.floor(low / tick) * tick : Math.floor((low - (low === 0 ? 0 : tick * 0.15)) / tick) * tick;
    const max = Math.ceil((high + tick * 0.05) / tick) * tick;
    const ticks: number[] = [];
    for (let value = min; value <= max + tick / 2; value += tick) ticks.push(Number(value.toFixed(6)));
    return { min, max, ticks };
  }, [series, reference, zeroBased]);

  const x = (index: number) => margin.left + step * (index + 0.5);
  const y = (value: number) =>
    scale ? margin.top + plotHeight - ((value - scale.min) / (scale.max - scale.min)) * plotHeight : margin.top + plotHeight;
  const format = (value: number | null) =>
    value === null ? "–" : value.toLocaleString("en-US", { maximumFractionDigits: decimals, minimumFractionDigits: 0 });
  const dateLabel = (key: string, long = false) => {
    const date = new Date(key + "T00:00:00Z");
    if (Number.isNaN(date.getTime())) return key;
    const text = date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: long ? "numeric" : undefined, timeZone: "UTC" });
    return bucket === "week" && long ? "Week of " + text : text;
  };

  function move(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const scaleX = box.width > 0 ? width / box.width : 1;
    const index = Math.floor(((event.clientX - box.left) * scaleX - margin.left) / step);
    setActive(count ? Math.min(count - 1, Math.max(0, index)) : null);
  }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (!count) return;
    const current = active ?? count - 1;
    const next =
      event.key === "ArrowLeft" ? current - 1
      : event.key === "ArrowRight" ? current + 1
      : event.key === "Home" ? 0
      : event.key === "End" ? count - 1
      : event.key === "Escape" ? -1
      : null;
    if (next === null) return;
    event.preventDefault();
    setActive(next < 0 ? null : Math.min(count - 1, Math.max(0, next)));
  }

  if (!scale) {
    return (
      <div className="grid h-40 place-items-center rounded-lg border border-dashed border-white/10 text-sm text-zinc-500">
        No data in this range yet
      </div>
    );
  }

  const columnWidth = Math.min(24, Math.max(1, step - 2));
  const tickIndexes = count <= 1 ? [0] : [0, Math.floor((count - 1) / 2), count - 1];
  const rows = labels.map((label, index) => ({ label, index })).filter(({ index }) => series.some((item) => isNumber(item.values[index])));

  return (
    <div>
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
        {series.length > 1 ? (
          <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-zinc-400">
            {series.map((item) => (
              <li key={item.key} className="flex items-center gap-1.5">
                <LegendKey kind={item.kind} tone={item.tone} />
                {item.label}
              </li>
            ))}
          </ul>
        ) : <span />}
        <p aria-live="polite" className="text-zinc-400">
          {active === null ? (
            <span className="text-zinc-600">Point at the chart, or focus it and use the arrow keys</span>
          ) : (
            <>
              <span className="text-zinc-500">{dateLabel(labels[active], true)}</span>
              {series.map((item) => (
                <span key={item.key} className="ml-3 inline-flex items-center gap-1.5">
                  {series.length > 1 ? <LegendKey kind="line" tone={item.tone} /> : null}
                  <span className="font-semibold text-zinc-100">{format(item.values[active])}{isNumber(item.values[active]) ? " " + unit : ""}</span>
                  {series.length > 1 ? <span className="text-zinc-500">{item.label}</span> : null}
                </span>
              ))}
            </>
          )}
        </p>
      </div>

      <div
        ref={frame}
        tabIndex={0}
        role="group"
        aria-label={title + ". Use the left and right arrow keys to read values."}
        aria-describedby={tableId}
        onKeyDown={key}
        onBlur={() => setActive(null)}
        className="mt-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
      >
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width={width}
          height={height}
          className="block h-auto w-full touch-pan-y"
          role="img"
          aria-label={title}
          onPointerMove={move}
          onPointerDown={move}
          onPointerLeave={() => setActive(null)}
        >
          {scale.ticks.map((tick) => (
            <g key={tick}>
              <line x1={margin.left} x2={width - margin.right} y1={y(tick)} y2={y(tick)} className="stroke-white/10" strokeWidth="1" />
              <text x={margin.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle" className="fill-zinc-500 text-[11px] tabular-nums">
                {format(tick)}
              </text>
            </g>
          ))}
          {tickIndexes.map((index, position) => (
            <text
              key={index + "-" + position}
              x={x(index)}
              y={height - 6}
              textAnchor={position === 0 ? "start" : position === tickIndexes.length - 1 ? "end" : "middle"}
              className="fill-zinc-500 text-[11px]"
            >
              {dateLabel(labels[index] ?? "")}
            </text>
          ))}

          {active !== null ? (
            <rect x={x(active) - step / 2} y={margin.top} width={step} height={plotHeight} className="fill-white/5" />
          ) : null}

          {reference ? (
            <g>
              <line x1={margin.left} x2={width - margin.right} y1={y(reference.value)} y2={y(reference.value)} className="stroke-zinc-400" strokeWidth="1" />
              <text x={width - margin.right} y={y(reference.value) - 5} textAnchor="end" className="fill-zinc-300 text-[11px]">
                {reference.label}
              </text>
            </g>
          ) : null}

          {series.map((item) => (
            <g key={item.key} className={toneClass[item.tone]}>
              {item.kind === "column"
                ? item.values.map((value, index) =>
                    isNumber(value) && value > scale.min ? (
                      <path key={index} d={column(x(index) - columnWidth / 2, y(value), columnWidth, y(scale.min) - y(value))} fill="currentColor" opacity={active === null || active === index ? 1 : 0.55} />
                    ) : null,
                  )
                : null}
              {item.kind === "dots"
                ? item.values.map((value, index) =>
                    isNumber(value) ? <circle key={index} cx={x(index)} cy={y(value)} r="3" fill="currentColor" opacity="0.7" /> : null,
                  )
                : null}
              {item.kind === "line" ? <LinePath values={item.values} x={x} y={y} /> : null}
            </g>
          ))}

          {active !== null ? (
            <g>
              <line x1={x(active)} x2={x(active)} y1={margin.top} y2={margin.top + plotHeight} className="stroke-zinc-400" strokeWidth="1" />
              {series.map((item) =>
                item.kind !== "column" && isNumber(item.values[active]) ? (
                  <circle key={item.key} cx={x(active)} cy={y(item.values[active] as number)} r="4.5" fill="currentColor" strokeWidth="2" className={toneClass[item.tone] + " stroke-viz-surface"} />
                ) : null,
              )}
            </g>
          ) : null}
        </svg>
      </div>

      <details id={tableId} className="mt-2 text-xs text-zinc-400">
        <summary className="cursor-pointer select-none text-zinc-500 hover:text-zinc-300">Data table</summary>
        <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-white/10">
          <table className="w-full border-collapse text-left tabular-nums">
            <caption className="sr-only">{title}</caption>
            <thead className="sticky top-0 bg-[#111318] text-zinc-500">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">{bucket === "week" ? "Week of" : "Date"}</th>
                {series.map((item) => (
                  <th key={item.key} scope="col" className="px-3 py-2 text-right font-medium">{item.label} ({unit})</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ label, index }) => (
                <tr key={index} className="border-t border-white/5">
                  <th scope="row" className="px-3 py-1.5 font-normal text-zinc-400">{dateLabel(label, true).replace("Week of ", "")}</th>
                  {series.map((item) => (
                    <td key={item.key} className="px-3 py-1.5 text-right text-zinc-200">{format(item.values[index])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

const toneClass: Record<ChartTone, string> = {
  primary: "text-viz-1",
  secondary: "text-viz-2",
  tertiary: "text-viz-3",
  muted: "text-zinc-500",
};

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function niceStep(rough: number): number {
  if (!(rough > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(rough));
  const fraction = rough / power;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10) * power;
}

/** A column that is square on the baseline and rounded at its data end. */
function column(left: number, top: number, width: number, height: number): string {
  const radius = Math.max(0, Math.min(4, width / 2, height));
  const right = left + width;
  const bottom = top + height;
  return `M${left} ${bottom}V${top + radius}Q${left} ${top} ${left + radius} ${top}H${right - radius}Q${right} ${top} ${right} ${top + radius}V${bottom}Z`;
}

function LinePath({ values, x, y }: { values: Array<number | null>; x: (index: number) => number; y: (value: number) => number }) {
  const points = values.map((value, index) => (isNumber(value) ? ([x(index), y(value)] as const) : null)).filter((point) => point !== null);
  if (!points.length) return null;
  const path = points.map(([px, py], index) => (index ? "L" : "M") + px.toFixed(1) + " " + py.toFixed(1)).join("");
  const [endX, endY] = points[points.length - 1];
  return (
    <>
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={endX} cy={endY} r="4" fill="currentColor" strokeWidth="2" className="stroke-viz-surface" />
    </>
  );
}

function LegendKey({ kind, tone }: { kind: ChartSeries["kind"]; tone: ChartTone }) {
  return (
    <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true" className={"shrink-0 " + toneClass[tone]}>
      {kind === "line" ? <line x1="1" x2="13" y1="5" y2="5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /> : null}
      {kind === "column" ? <rect x="3" y="1" width="8" height="8" rx="2" fill="currentColor" /> : null}
      {kind === "dots" ? <circle cx="7" cy="5" r="3" fill="currentColor" opacity="0.7" /> : null}
    </svg>
  );
}
