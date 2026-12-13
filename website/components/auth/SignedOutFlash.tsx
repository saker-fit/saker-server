"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import ToastStack, { type ToastMessage } from "@/components/ui/ToastStack";
import { SIGNED_OUT_QUERY_PARAM } from "@/lib/auth/redirect";

export default function SignedOutFlash({ message }: { message: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (searchParams.get(SIGNED_OUT_QUERY_PARAM) !== "1") {
      return;
    }

    setVisible(true);

    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete(SIGNED_OUT_QUERY_PARAM);
    const nextUrl = nextParams.size > 0 ? `${pathname}?${nextParams.toString()}` : pathname;
    router.replace(nextUrl);
  }, [pathname, router, searchParams]);

  useEffect(() => {
    if (!visible) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setVisible(false);
    }, 5000);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [visible]);

  const toasts: ToastMessage[] = visible
    ? [{ id: 1, tone: "success", message }]
    : [];

  return <ToastStack toasts={toasts} onDismiss={() => setVisible(false)} />;
}
