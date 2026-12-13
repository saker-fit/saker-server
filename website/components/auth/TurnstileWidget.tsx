"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

import { TURNSTILE_RESPONSE_FIELD, TURNSTILE_SITE_KEY } from "@/lib/auth/turnstile";

type TurnstileApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      "response-field-name"?: string;
      theme?: "auto" | "light" | "dark";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let scriptPromise: Promise<TurnstileApi> | null = null;

// Inserted by trusted code, so the nonce + strict-dynamic CSP admits it.
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SCRIPT_URL;
      script.async = true;
      script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile_unavailable")));
      script.onerror = () => {
        scriptPromise = null;
        reject(new Error("turnstile_unavailable"));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

/**
 * Renders a Turnstile check. Inside a form it posts the token as
 * `cf-turnstile-response`; `onToken` also receives it (null when expired).
 * Tokens are single-use: inside a server-action form the check resets after
 * every completed submission, including a redirect back to the same page;
 * client-handled forms change `resetKey` after each attempt.
 */
export default function TurnstileWidget({
  onToken,
  resetKey,
  className,
}: {
  onToken?: (token: string | null) => void;
  resetKey?: unknown;
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const tokenListener = useRef(onToken);
  tokenListener.current = onToken;

  // useFormStatus reports pending only for a server-action <form> ancestor.
  const { pending } = useFormStatus();
  const wasPending = useRef(false);
  const [submissions, setSubmissions] = useState(0);
  useEffect(() => {
    if (wasPending.current && !pending) setSubmissions((count) => count + 1);
    wasPending.current = pending;
  }, [pending]);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !container.current) return;
    let cancelled = false;
    let widgetId: string | null = null;
    let api: TurnstileApi | null = null;
    tokenListener.current?.(null);
    loadTurnstile()
      .then((loaded) => {
        if (cancelled || !container.current) return;
        api = loaded;
        widgetId = loaded.render(container.current, {
          sitekey: TURNSTILE_SITE_KEY,
          "response-field-name": TURNSTILE_RESPONSE_FIELD,
          theme: "dark",
          callback: (token) => tokenListener.current?.(token),
          "expired-callback": () => tokenListener.current?.(null),
          "error-callback": () => tokenListener.current?.(null),
        });
      })
      .catch(() => tokenListener.current?.(null));
    return () => {
      cancelled = true;
      if (api && widgetId) {
        try {
          api.remove(widgetId);
        } catch {
          /* The widget is already gone. */
        }
      }
    };
  }, [resetKey, submissions]);

  if (!TURNSTILE_SITE_KEY) return null;
  return <div ref={container} className={className ?? "min-h-[65px]"} />;
}
