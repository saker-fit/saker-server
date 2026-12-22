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
  DEVICE_SCALE_MAX,
  DEVICE_SCALE_MIN,
  DEVICE_SCALE_STEP,
  deviceBackgroundPresets,
  deviceMockupPresets,
  getDeviceBackgroundPreset,
  getDeviceMockupPreset,
} from "@/app/ops/design/design-config";
import {
  clampOffsetsToViewport,
  getDeviceViewportRect,
  renderDeviceMockupCanvas,
} from "@/app/ops/design/design-render";
import type { DeviceMockupState, LoadedDesignImage } from "@/app/ops/design/design-types";

interface DeviceMockupEditorProps {
  image: LoadedDesignImage | null;
  state: DeviceMockupState;
  onChange: (state: DeviceMockupState) => void;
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

export default function DeviceMockupEditor({
  image,
  state,
  onChange,
  onReset,
}: DeviceMockupEditorProps) {
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const [dragging, setDragging] = useState(false);

  const preset = getDeviceMockupPreset(state.presetId);

  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !image) return;

    renderDeviceMockupCanvas(canvas, image.image, image.width, image.height, state);
  }, [image, state]);

  function commitOffsets(nextOffsetX: number, nextOffsetY: number) {
    if (!image) return;

    const viewport = getDeviceViewportRect(preset, state);
    const clamped = clampOffsetsToViewport(
      image.width,
      image.height,
      viewport.width,
      viewport.height,
      state.scale,
      nextOffsetX,
      nextOffsetY,
    );

    onChange({
      ...state,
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

    const canvas = previewCanvasRef.current;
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
          <h2 className="text-xl font-semibold">Device Mockup</h2>
          <p className="mt-1 text-sm text-builder-muted">
            Fixed portrait phone frames for marketing-style app screenshots.
          </p>
        </div>

        <FormField label="Preset">
          <select
            value={state.presetId}
            onChange={(event) => {
              const nextPreset = getDeviceMockupPreset(event.target.value);

              onChange({
                ...state,
                presetId: nextPreset.id,
                backgroundId: nextPreset.backgroundId,
                scale: 1,
                offsetX: 0,
                offsetY: 0,
              });
            }}
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text"
          >
            {deviceMockupPresets.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </FormField>

        <FormField label="Background">
          <select
            value={state.backgroundId}
            onChange={(event) => {
              const nextBackground = getDeviceBackgroundPreset(event.target.value);

              onChange({
                ...state,
                backgroundId: nextBackground.id,
              });
            }}
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text"
          >
            {deviceBackgroundPresets.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </FormField>

        <FormField label={`Screenshot Scale · ${state.scale.toFixed(2)}x`}>
          <input
            type="range"
            min={DEVICE_SCALE_MIN}
            max={DEVICE_SCALE_MAX}
            step={DEVICE_SCALE_STEP}
            value={state.scale}
            onChange={(event) => {
              const nextScale = Number(event.target.value);
              if (!image) {
                onChange({
                  ...state,
                  scale: nextScale,
                });
                return;
              }

              const viewport = getDeviceViewportRect(preset, state);
              const clamped = clampOffsetsToViewport(
                image.width,
                image.height,
                viewport.width,
                viewport.height,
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

        <div className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => onChange({ ...state, showBorder: !state.showBorder })}
            className={`rounded-xl px-4 py-2 text-sm transition-colors ${toggleClasses(state.showBorder)}`}
          >
            Border {state.showBorder ? "On" : "Off"}
          </button>
          <button
            type="button"
            onClick={() => onChange({ ...state, showTopBar: !state.showTopBar })}
            className={`rounded-xl px-4 py-2 text-sm transition-colors ${toggleClasses(state.showTopBar)}`}
          >
            Top Bar {state.showTopBar ? "On" : "Off"}
          </button>
        </div>

        <button
          type="button"
          onClick={onReset}
          className="w-full rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
        >
          Reset Placement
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
            placeholder="Optional caption above the device"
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

      <section className="min-w-0 rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold">Live Preview</h3>
            <p className="mt-1 text-sm text-builder-muted">
              Drag inside the device viewport to reposition the screenshot. Captions stay above the
              device frame and never overlap it.
            </p>
          </div>
          <p className="text-xs uppercase tracking-[0.18em] text-builder-muted">
            {preset.outputWidth} × {preset.outputHeight}
          </p>
        </div>

        <div className="mt-5 flex min-h-[760px] items-center justify-center rounded-2xl border border-builder-border bg-builder-bg/40 p-6 xl:min-h-[860px]">
          {image ? (
            <canvas
              ref={previewCanvasRef}
              width={preset.outputWidth}
              height={preset.outputHeight}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishDragging}
              onPointerCancel={finishDragging}
              onPointerLeave={(event) => {
                if (dragging) finishDragging(event);
              }}
              className={`block h-auto w-full touch-none select-none rounded-[2rem] ${
                dragging ? "cursor-grabbing" : "cursor-grab"
              }`}
            />
          ) : (
            <div className="max-w-md text-center">
              <p className="text-sm text-builder-text">Upload a screenshot to start.</p>
              <p className="mt-2 text-sm text-builder-muted">
                This mode keeps the canvas constrained to a code-defined phone frame.
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
