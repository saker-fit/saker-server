"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { buildSignedOutRedirectPath } from "@/lib/auth/redirect";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

type SignOutResult = {
  error: string | null;
};

export default function SignOutButton({
  redirectPath,
  dialogTitle,
  dialogDescription,
  onSignOut,
  onAfterSignOut,
  onError,
  className,
  role,
  title,
  children,
}: {
  redirectPath: string;
  dialogTitle: string;
  dialogDescription: string;
  onSignOut: () => Promise<SignOutResult>;
  onAfterSignOut?: () => void;
  onError?: (message: string) => void;
  className: string;
  role?: React.AriaRole;
  title?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  async function handleConfirm() {
    setPending(true);

    try {
      const result = await onSignOut();
      if (result.error) {
        setPending(false);
        setOpen(false);
        onError?.(result.error);
        return;
      }

      onAfterSignOut?.();
      router.push(buildSignedOutRedirectPath(redirectPath));
    } catch {
      setPending(false);
      setOpen(false);
      onError?.("Unable to sign out right now.");
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={className}
        role={role}
        title={title}
        aria-label="Sign out"
      >
        {children}
      </button>

      <ConfirmDialog
        open={open}
        title={dialogTitle}
        description={dialogDescription}
        confirmLabel="Sign out"
        pending={pending}
        pendingLabel="Signing out..."
        onClose={() => {
          if (!pending) {
            setOpen(false);
          }
        }}
        onConfirm={handleConfirm}
      />
    </>
  );
}
