"use client";

import { useEffect, useRef, useState } from "react";

import FormField from "@/app/ops/_components/form-field";
import {
  CAPTION_OFFSET_MAX,
  CAPTION_OFFSET_MIN,
  CAPTION_OFFSET_STEP,
  CAPTION_SIZE_MAX,
  CAPTION_SIZE_MIN,
  CAPTION_SIZE_STEP,
  SNIPPET_SCALE_MAX,
  SNIPPET_SCALE_MIN,
  SNIPPET_SCALE_STEP,
  getProductSnippetPreset,
  productSnippetPresets,
} from "@/app/ops/design/design-config";
import {
  clamp,
  clampOffsetsToViewport,
  getSnippetContentRect,
  renderProductSnippetCanvas,
  renderSnippetStageCanvas,
} from "@/app/ops/design/design-render";
import type { LoadedDesignImage, ProductSnippetState } from "@/app/ops/design/design-types";

interface ProductSnippetEditorProps {
  image: LoadedDesignImage | null;
  state: ProductSnippetState;
  onChange: (state: ProductSnippetState) => void;
  onReset: () => void;
}

type DragState = {
  pointerId: number;
  clientX: number;
  clientY: number;
};

function toggleClasses(active: boolean) {
  return active
    ? "bg-builder-accent text-white"
    : "border border-builder-border text-builder-muted hover:text-builder-text";
}

export default function ProductSnippetEditor({
  image,
  state,
  onChange,
  onReset,
}: ProductSnippetEditorProps) {
  const stageCanvasRef = useRef<HTMLCanvasElement>(null);
  const outputCanvasRef = useRef<HTMLCanvasElement>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const [dragging, setDragging] = useState(false);

  const preset = getProductSnippetPreset(state.presetId);
  const contentRect = getSnippetContentRect(preset, state);

  useEffect(() => {
    if (!image) return;

    if (stageCanvasRef.current) {
      renderSnippetStageCanvas(stageCanvasRef.current, image.image, image.width, image.height, state);
    }

    if (outputCanvasRef.current) {
      renderProductSnippetCanvas(
        outputCanvasRef.current,
        image.image,
        image.width,
        image.height,
        state,
      );
    }
  }, [image, state]);

  function commitOffsets(nextOffsetX: number, nextOffsetY: number, scale = state.scale) {
    if (!image) return;

    const clamped = clampOffsetsToViewport(
      image.width,
      image.height,
      contentRect.width,
      contentRect.height,
      scale,
      nextOffsetX,
      nextOffsetY,
    );

    onChange({
      ...state,
      scale,
      offsetX: clamped.offsetX,
      offsetY: clamped.offsetY,
    });
  }

  function handlePointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!image) return;

    dragStateRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }

  function handlePointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!image || !dragStateRef.current || dragStateRef.current.pointerId !== event.pointerId) {
      return;
    }

    const canvas = stageCanvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const deltaX = ((event.clientX - dragStateRef.current.clientX) * canvas.width) / rect.width;
    const deltaY = ((event.clientY - dragStateRef.current.clientY) * canvas.height) / rect.height;

    dragStateRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
    };

    commitOffsets(state.offsetX + deltaX, state.offsetY + deltaY);
  }

  function finishDragging(event?: React.PointerEvent<HTMLCanvasElement>) {
    if (event && dragStateRef.current && dragStateRef.current.pointerId === event.pointerId) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    dragStateRef.current = null;
    setDragging(false);
  }

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
      <section className="space-y-4 rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
        <div>
          <h2 className="text-xl font-semibold">Product Snippet</h2>
          <p className="mt-1 text-sm text-builder-muted">
            Crop a fixed-ratio detail and add lightweight presentation styling.
          </p>
        </div>

        <FormField label="Aspect Preset">
          <select
            value={state.presetId}
            onChange={(event) => {
              const nextPreset = getProductSnippetPreset(event.target.value);
              onChange({
                presetId: nextPreset.id,
                scale: 1,
                offsetX: 0,
                offsetY: 0,
                padding: nextPreset.defaultPadding,
                cornerRadius: nextPreset.defaultCornerRadius,
                shadow: nextPreset.defaultShadow,
                captionText: state.captionText,
                captionSize: state.captionSize,
                captionOffsetY: state.captionOffsetY,
              });
            }}
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text"
          >
            {productSnippetPresets.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </FormField>

        <FormField label={`Zoom · ${state.scale.toFixed(2)}x`}>
          <input
            type="range"
            min={SNIPPET_SCALE_MIN}
            max={SNIPPET_SCALE_MAX}
            step={SNIPPET_SCALE_STEP}
            value={state.scale}
            onChange={(event) => {
              const nextScale = Number(event.target.value);
              if (!image) {
                onChange({ ...state, scale: nextScale });
                return;
              }

              const nextContentRect = getSnippetContentRect(preset, state);
              const clamped = clampOffsetsToViewport(
                image.width,
                image.height,
                nextContentRect.width,
                nextContentRect.height,
                nextScale,
                state.offsetX,
                state.offsetY,
              );

              onChange({
                ...state,
                scale: nextScale,
                offsetX: clamped.offsetX,
                offsetY: clamped.offsetY,
              });
            }}
            className="w-full accent-builder-accent"
          />
        </FormField>

        <FormField label={`Padding · ${state.padding}px`}>
          <input
            type="range"
            min={0}
            max={preset.maxPadding}
            step={1}
            value={state.padding}
            onChange={(event) =>
              onChange({
                ...state,
                padding: Number(event.target.value),
              })
            }
            className="w-full accent-builder-accent"
          />
        </FormField>

        <FormField label={`Corner Radius · ${state.cornerRadius}px`}>
          <input
            type="range"
            min={0}
            max={preset.maxCornerRadius}
            step={1}
            value={state.cornerRadius}
            onChange={(event) =>
              onChange({
                ...state,
                cornerRadius: clamp(Number(event.target.value), 0, preset.maxCornerRadius),
              })
            }
            className="w-full accent-builder-accent"
          />
        </FormField>

        <button
          type="button"
          onClick={() => onChange({ ...state, shadow: !state.shadow })}
          className={`w-full rounded-xl px-4 py-2 text-sm transition-colors ${toggleClasses(state.shadow)}`}
        >
          Shadow {state.shadow ? "On" : "Off"}
        </button>

        <button
          type="button"
          onClick={onReset}
          className="w-full rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
        >
          Reset Crop
        </button>

        <FormField label="Caption">
          <textarea
            value={state.captionText}
            onChange={(event) =>
              onChange({
                ...state,
                captionText: event.target.value,
              })
            }
            rows={3}
            placeholder="Optional caption above the snippet"
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text font-builder placeholder:text-builder-muted/50"
          />
        </FormField>

        <FormField label={`Caption Size · ${state.captionSize}px`}>
          <input
            type="range"
            min={CAPTION_SIZE_MIN}
            max={CAPTION_SIZE_MAX}
            step={CAPTION_SIZE_STEP}
            value={state.captionSize}
            onChange={(event) =>
              onChange({
                ...state,
                captionSize: Number(event.target.value),
              })
            }
            className="w-full accent-builder-accent"
          />
        </FormField>

        <FormField label={`Caption Vertical Position · ${state.captionOffsetY}px`}>
          <input
            type="range"
            min={CAPTION_OFFSET_MIN}
            max={CAPTION_OFFSET_MAX}
            step={CAPTION_OFFSET_STEP}
            value={state.captionOffsetY}
            onChange={(event) =>
              onChange({
                ...state,
                captionOffsetY: Number(event.target.value),
              })
            }
            className="w-full accent-builder-accent"
          />
        </FormField>
      </section>

      <section className="min-w-0 space-y-6 rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
        <div>
          <h3 className="text-lg font-semibold">Crop Stage</h3>
          <p className="mt-1 text-sm text-builder-muted">
            Drag the screenshot inside the fixed crop window, then refine padding and radius.
            Captions render above the snippet instead of over it.
          </p>
        </div>

        <div className="rounded-2xl border border-builder-border bg-builder-bg/40 p-4">
          {image ? (
            <canvas
              ref={stageCanvasRef}
              width={preset.outputWidth}
              height={preset.outputHeight}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishDragging}
              onPointerCancel={finishDragging}
              onPointerLeave={(event) => {
                if (dragging) finishDragging(event);
              }}
              className={`block w-full touch-none select-none rounded-2xl ${
                dragging ? "cursor-grabbing" : "cursor-grab"
              }`}
            />
          ) : (
            <div className="flex min-h-[260px] items-center justify-center text-center">
              <div className="max-w-md">
                <p className="text-sm text-builder-text">Upload a screenshot to start.</p>
                <p className="mt-2 text-sm text-builder-muted">
                  The crop stage stays locked to a fixed website aspect ratio.
                </p>
              </div>
            </div>
          )}
        </div>

        <div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-lg font-semibold">Output Preview</h3>
            <p className="text-xs uppercase tracking-[0.18em] text-builder-muted">
              {preset.outputWidth} × {preset.outputHeight}
            </p>
          </div>
          <div className="rounded-2xl border border-builder-border bg-[linear-gradient(45deg,rgba(20,20,20,0.9)_25%,transparent_25%),linear-gradient(-45deg,rgba(20,20,20,0.9)_25%,transparent_25%),linear-gradient(45deg,transparent_75%,rgba(12,12,12,0.9)_75%),linear-gradient(-45deg,transparent_75%,rgba(12,12,12,0.9)_75%)] bg-[length:16px_16px] bg-[position:0_0,0_8px,8px_-8px,-8px_0px] p-4">
            {image ? (
              <canvas
                ref={outputCanvasRef}
                width={preset.outputWidth}
                height={preset.outputHeight}
                className="block w-full rounded-2xl"
              />
            ) : (
              <div className="flex min-h-[180px] items-center justify-center text-sm text-builder-muted">
                Preview available after upload
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
