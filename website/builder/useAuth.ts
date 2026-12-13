"use client";

import { useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";

import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { AuthMessages } from "@/lib/auth/auth-messages";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaError } from "@/lib/auth/turnstile";
import { getSupabaseBrowserEnvError, hasSupabaseBrowserEnv } from "../lib/supabase/env";
import { useBuilderStore } from "./store";
import { supabase } from "./supabaseClient";

export type SignOutResult = {
    error: string | null;
};

function missingSession(error:unknown) {
    const value=error as {name?:string;code?:string}|null;
    return value?.name==='AuthSessionMissingError' || value?.code==='auth_session_missing';
}

export function useAuth() {
    const [user, setUser] = useState<User | null>(null);
    const [loading, setLoading] = useState(true);
    const [sessionError,setSessionError]=useState<string|null>(null);
    const authError = getSupabaseBrowserEnvError() ?? sessionError;
    const isConfigured = hasSupabaseBrowserEnv();

    useEffect(() => {
        if (!isConfigured) {
            setUser(null);
            setLoading(false);
            return;
        }

        let cancelled = false;
        let authEventReceived = false;
        supabase.auth.getUser().then(({ data: { user: validatedUser }, error }) => {
            if (cancelled || authEventReceived) return;
            if(error) {
                if(missingSession(error)) {
                    useBuilderStore.getState().setWorkspaceOwner(null);
                    setUser(null);setSessionError(null);setLoading(false);return;
                }
                setSessionError('Your session could not be verified. Check your connection and sign in again if needed.');
                setLoading(false);
                return;
            }
            const account = getSakerAccountUser(validatedUser);
            useBuilderStore.getState().setWorkspaceOwner(account?.id ?? null);
            setUser(account);
            setSessionError(null);
            setLoading(false);
        }).catch((error) => {
            if(cancelled || authEventReceived)return;
            if(missingSession(error)) {
                useBuilderStore.getState().setWorkspaceOwner(null);
                setUser(null);setSessionError(null);setLoading(false);return;
            }
            // A network failure is not an authoritative logout. Keep the
            // recoverable workspace until an auth event verifies the owner.
            setSessionError('Your session could not be verified. Check your connection and sign in again if needed.');
            setLoading(false);
        });

        const {
            data: { subscription },
        } = supabase.auth.onAuthStateChange((event, session) => {
            // Initial persisted session data cannot outrank getUser verification.
            if(event==='INITIAL_SESSION') return;
            authEventReceived = true;
            const account = getSakerAccountUser(session?.user);
            useBuilderStore.getState().setWorkspaceOwner(account?.id ?? null);
            setUser(account);
            setSessionError(null);
            setLoading(false);
        });

        return () => { cancelled = true; subscription.unsubscribe(); };
    }, [isConfigured]);

    const signInWithEmail = async (email: string, password: string, captchaToken?: string) => {
        if (!isConfigured) {
            return { error: authError ?? "Supabase auth is not configured for this deployment." };
        }

        try {
            const { error } = await supabase.auth.signInWithPassword({
                email,
                password,
                options: { captchaToken },
            });
            if (error) {
                // Fixed copy, as the app and /login: provider text is never shown.
                if (isCaptchaError(error)) return { error: CAPTCHA_REQUIRED_MESSAGE };
                if (error.status === 429 || error.code?.startsWith("over_")) return { error: AuthMessages.tooManyAttempts };
                if (error.code === "invalid_credentials") return { error: AuthMessages.incorrectCredentials };
                if (error.code === "email_not_confirmed") return { error: "Confirm your email first: sign in at saker.fit/login to get a new code." };
                return { error: AuthMessages.signInFailed };
            }
            return { error: null };
        } catch {
            return {error:'Sign in could not be completed. Check your connection and try again.'};
        }
    };

    const signOut = async () => {
        if (!isConfigured) {
            useBuilderStore.getState().reset();
            return { error: null } satisfies SignOutResult;
        }

        const { error } = await supabase.auth.signOut({ scope: "local" });
        if (error) {
            return { error: error.message } satisfies SignOutResult;
        }

        useBuilderStore.getState().setWorkspaceOwner(null);
        return { error: null } satisfies SignOutResult;
    };

    return { user, loading, signInWithEmail, signOut, authError, isConfigured };
}
