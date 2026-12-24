"use client";

import { useEffect, useRef, useState } from "react";

import FormField from "@/app/ops/_components/form-field";
import DeviceMockupEditor from "@/app/ops/design/DeviceMockupEditor";
import ProductSnippetEditor from "@/app/ops/design/ProductSnippetEditor";
import {
  DESIGN_INPUT_ACCEPT,
  createDefaultDeviceMockupState,
  createDefaultProductSnippetState,
  getDeviceMockupPreset,
  getProductSnippetPreset,
} from "@/app/ops/design/design-config";
import { disposeDesignImage, loadDesignImage } from "@/app/ops/design/design-image";
import {
  buildExportFilename,
  exportCanvasToBlob,
  renderDeviceMockupCanvas,
  renderProductSnippetCanvas,
} from "@/app/ops/design/design-render";
import type {
  DesignMode,
  DeviceMockupState,
  LoadedDesignImage,
  ProductSnippetState,
} from "@/app/ops/design/design-types";

function modeButtonClasses(active: boolean) {
  return active
    ? "bg-builder-accent text-white"
    : "text-builder-muted hover:text-builder-text";
}

function formatFileSize(bytes: number) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  return `${Math.ceil(bytes / 1024)} KB`;
}

export default function DesignWorkspace() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<DesignMode>("device");
  const [image, setImage] = useState<LoadedDesignImage | null>(null);
  const [deviceState, setDeviceState] = useState<DeviceMockupState>(
    createDefaultDeviceMockupState(),
  );
  const [snippetState, setSnippetState] = useState<ProductSnippetState>(
    createDefaultProductSnippetState(),
  );
  const [fileError, setFileError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    return () => {
      disposeDesignImage(image);
    };
  }, [image]);

  const activePreset =
    mode === "device"
      ? getDeviceMockupPreset(deviceState.presetId)
      : getProductSnippetPreset(snippetState.presetId);

  const exportFilename = image
    ? buildExportFilename(
        image.fileName,
        mode === "device" ? activePreset.label : `${activePreset.label} snippet`,
      )
    : "design-export.png";

  async function replaceImage(nextImage: LoadedDesignImage) {
    setImage((current) => {
      disposeDesignImage(current);
      return nextImage;
    });

    setDeviceState(createDefaultDeviceMockupState());
    setSnippetState(createDefaultProductSnippetState());
    setFileError(null);
    setExportError(null);
    setExportMessage(null);
  }

  async function handleFileSelection(file: File | null) {
    if (!file) return;

    setFileError(null);
    setExportError(null);
    setExportMessage(null);

    try {
      const nextImage = await loadDesignImage(file);
      await replaceImage(nextImage);
    } catch (error) {
      setFileError(error instanceof Error ? error.message : "Could not load this screenshot.");
    }
  }

  async function handleExport() {
    if (!image || exporting) return;

    setExporting(true);
    setExportError(null);
    setExportMessage(null);

    try {
      const canvas = document.createElement("canvas");

      if (mode === "device") {
        renderDeviceMockupCanvas(canvas, image.image, image.width, image.height, deviceState);
      } else {
        renderProductSnippetCanvas(canvas, image.image, image.width, image.height, snippetState);
      }

      const blob = await exportCanvasToBlob(canvas);
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = exportFilename;
      anchor.click();
      URL.revokeObjectURL(objectUrl);
      setExportMessage(`Downloaded ${exportFilename}`);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "PNG export failed.");
    } finally {
      setExporting(false);
    }
  }

  function clearImage() {
    setImage((current) => {
      disposeDesignImage(current);
      return null;
    });
    setDeviceState(createDefaultDeviceMockupState());
    setSnippetState(createDefaultProductSnippetState());
    setFileError(null);
    setExportError(null);
    setExportMessage(null);
  }

  return (
    <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold">Design</h2>
          <p className="mt-1 text-sm text-builder-muted">
            Local-only PNG tooling for internal website asset prep.
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-builder-border bg-builder-bg p-1">
          <button
            type="button"
            onClick={() => setMode("device")}
            className={`rounded-lg px-4 py-2 text-sm transition-colors ${modeButtonClasses(mode === "device")}`}
          >
            Device Mockup
          </button>
          <button
            type="button"
            onClick={() => setMode("snippet")}
            className={`rounded-lg px-4 py-2 text-sm transition-colors ${modeButtonClasses(mode === "snippet")}`}
          >
            Product Snippet
          </button>
        </div>
      </div>

      <div className="space-y-6">
        <div className="space-y-6">
          <section className="rounded-2xl border border-builder-border bg-builder-bg/50 p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold">Source Screenshot</h3>
                <p className="mt-1 text-sm text-builder-muted">
                  PNG, JPG, or WEBP up to 10 MB. Files never leave this browser session.
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className="rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white"
                >
                  {image ? "Replace Image" : "Upload Image"}
                </button>
                {image ? (
                  <button
                    type="button"
                    onClick={clearImage}
                    className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
                  >
                    Clear
                  </button>
                ) : null}
              </div>
            </div>

            <input
              ref={inputRef}
              type="file"
              accept={DESIGN_INPUT_ACCEPT}
              onChange={(event) => {
                void handleFileSelection(event.target.files?.[0] ?? null);
                event.target.value = "";
              }}
              className="hidden"
            />

            {image ? (
              <div className="mt-4 grid gap-3 md:grid-cols-3">
                <div className="rounded-2xl border border-builder-border bg-builder-surface/50 p-4">
                  <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">File</p>
                  <p className="mt-2 break-all text-sm text-builder-text">{image.fileName}</p>
                </div>
                <div className="rounded-2xl border border-builder-border bg-builder-surface/50 p-4">
                  <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Source Size</p>
                  <p className="mt-2 text-sm text-builder-text">
                    {image.width} × {image.height}
                  </p>
                </div>
                <div className="rounded-2xl border border-builder-border bg-builder-surface/50 p-4">
                  <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Type</p>
                  <p className="mt-2 text-sm text-builder-text">
                    {image.mimeType} · {formatFileSize(image.size)}
                  </p>
                </div>
              </div>
            ) : null}

            {fileError ? <p className="mt-4 text-sm text-red-400">{fileError}</p> : null}
          </section>

          {mode === "device" ? (
            <DeviceMockupEditor
              image={image}
              state={deviceState}
              onChange={setDeviceState}
              onReset={() => setDeviceState(createDefaultDeviceMockupState(deviceState.presetId))}
            />
          ) : (
            <ProductSnippetEditor
              image={image}
              state={snippetState}
              onChange={setSnippetState}
              onReset={() => setSnippetState(createDefaultProductSnippetState(snippetState.presetId))}
            />
          )}
        </div>

        <aside className="space-y-6">
          <section className="rounded-2xl border border-builder-border bg-builder-bg/50 p-6">
            <h3 className="text-lg font-semibold">Export</h3>
            <p className="mt-1 text-sm text-builder-muted">
              The generated PNG downloads locally. Nothing is saved or uploaded.
            </p>

            <div className="mt-5 space-y-4 text-sm">
              <div>
                <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Mode</p>
                <p className="mt-1 text-builder-text">
                  {mode === "device" ? "Device Mockup" : "Product Snippet"}
                </p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Preset</p>
                <p className="mt-1 text-builder-text">{activePreset.label}</p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Output</p>
                <p className="mt-1 text-builder-text">
                  {activePreset.outputWidth} × {activePreset.outputHeight}
                </p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Filename</p>
                <p className="mt-1 break-all text-builder-text">{exportFilename}</p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={!image || exporting}
              className="mt-5 w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
            >
              {exporting ? "Exporting..." : "Export PNG"}
            </button>

            {exportMessage ? <p className="mt-3 text-sm text-green-400">{exportMessage}</p> : null}
            {exportError ? <p className="mt-3 text-sm text-red-400">{exportError}</p> : null}
          </section>

          <section className="rounded-2xl border border-builder-border bg-builder-bg/50 p-6">
            <h3 className="text-lg font-semibold">Notes</h3>
            <div className="mt-4 space-y-4 text-sm text-builder-muted">
              <p>
                Device mode keeps composition constrained to a marketing-style mobile frame with
                optional chrome.
              </p>
              <p>
                Snippet mode stays locked to a website aspect ratio and exports a transparent PNG
                with lightweight styling.
              </p>
              <p>
                Captions render as plain text above the artwork and stay identical between live
                preview and downloaded export.
              </p>
              <FormField label="Privacy">
                <p className="rounded-2xl border border-builder-border bg-builder-surface/50 px-3 py-3 text-sm text-builder-text">
                  Uploaded screenshots remain browser-local for this v1 tool.
                </p>
              </FormField>
            </div>
          </section>
        </aside>
      </div>
    </section>
  );
}
