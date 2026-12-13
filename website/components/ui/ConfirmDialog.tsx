"use client";

import { Loader2, X } from "lucide-react";
import { useId, useRef } from "react";
import { useDialogFocus } from "./use-dialog-focus";

import { SakerButton, SakerDialogPanel, SakerIconButton } from "@/components/ui/saker-ui";

export default function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  pending = false,
  pendingLabel = "Working...",
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  pending?: boolean;
  pendingLabel?: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useDialogFocus(open, panel, onClose, pending);
  if (!open) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 backdrop-blur-sm"
      onClick={pending ? undefined : onClose}
    >
      <div
        ref={panel}
        tabIndex={-1}
        className="w-full max-w-sm"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={pending}
      >
        <SakerDialogPanel className="p-6">
          <div className="mb-4 flex items-center justify-between">
            <h3 id={titleId} className="text-lg font-semibold text-builder-text">
              {title}
            </h3>
            <SakerIconButton
              type="button"
              onClick={onClose}
              disabled={pending}
              tone="ghost"
              aria-label="Close confirmation dialog"
            >
              <X className="h-5 w-5" />
            </SakerIconButton>
          </div>

          <p id={descriptionId} className="text-sm leading-6 text-builder-muted">{description}</p>

          <div className="mt-6 flex gap-3">
            <SakerButton
              type="button"
              onClick={onClose}
              disabled={pending}
              className="flex-1"
            >
              {cancelLabel}
            </SakerButton>
            <SakerButton
              type="button"
              onClick={() => void onConfirm()}
              disabled={pending}
              tone="primary"
              className="flex-1"
            >
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              <span>{pending ? pendingLabel : confirmLabel}</span>
            </SakerButton>
          </div>
        </SakerDialogPanel>
      </div>
    </div>
  );
}
