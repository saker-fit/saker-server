import { useDialogFocus } from '@/components/ui/use-dialog-focus';
import React, { useMemo, useState, useRef, useCallback, useEffect, useId, useLayoutEffect } from 'react';
import { Bot, Sparkles, Download, Upload, Smartphone, LogIn, LogOut, X, AlertCircle, FileUp, ClipboardPaste, RefreshCw, Settings, Search, Check, CheckCircle2, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useBuilderStore, markPendingGuestSend, hasPendingGuestSend, clearPendingGuestSend } from './store';
import { buildCreateAccountUrl } from '@/lib/auth/redirect';
import { useAuth } from './useAuth';
import type { LoadedPlanFromSupabaseResult } from './loadFromDevice';
import { loadDevicePlanIntoBuilder } from './devicePlanImport';
import { loadCompletedPlannerActivities } from './completedActivities';
import { hasOnlyStarterPlanTargets } from './premadeTemplates';
import CompileReviewModal from './CompileReviewModal';
import {
    compileBuilderPlan,
    type CompilePlanIssue,
    validateBuilderPlanBasics,
    validateCompiledPlanForPublish,
} from '../lib/plans/builderCompile';
import { loadApprovedExerciseCatalog, searchApprovedExerciseOptions } from '../lib/exercises/approvedCatalog';
import { supabase } from './supabaseClient';
import { getCurrentDateString, isValidPlanDateString } from '../lib/plans/planDates.ts';
import SignedOutFlash from '@/components/auth/SignedOutFlash';
import SignOutButton from '@/components/auth/SignOutButton';
import TurnstileWidget from '@/components/auth/TurnstileWidget';
import ToastStack, { type ToastMessage } from '@/components/ui/ToastStack';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { buildExerciseSourceKey, getApprovedExerciseEquipmentOptions } from './exerciseVisibility';

let _toastId = 0;

/* ─── Auth Modal ───────────────────────────────────────────────── */

const AuthModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
    const { signInWithEmail } = useAuth();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [captchaToken, setCaptchaToken] = useState<string | null>(null);
    const [captchaAttempt, setCaptchaAttempt] = useState(0);

    const panelRef=useRef<HTMLDivElement>(null);
    const dialogId=useId();
    useDialogFocus(open,panelRef,onClose,loading);
    if (!open) return null;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError('');
        const result = await signInWithEmail(email, password, captchaToken ?? undefined);
        // Tokens are single-use; every attempt needs a fresh check.
        setCaptchaAttempt((attempt) => attempt + 1);
        setLoading(false);
        if (result.error) {
            setError(result.error);
        } else {
            onClose();
        }
    };

    return (
        <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={loading ? undefined : onClose}>
            <div
                ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={dialogId} tabIndex={-1}
                className="saker-product-dialog max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto overscroll-contain p-6"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between mb-6">
                    <h3 id={dialogId} className="text-lg font-builder font-semibold text-builder-text">Sign In to Saker</h3>
                    <button disabled={loading} onClick={onClose} className="rounded-lg p-2 text-builder-muted transition-colors hover:bg-white/5 hover:text-builder-text" aria-label="Close sign in">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                    <input
                        type="email" aria-label="Email address" autoComplete="username"
                        placeholder="Email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        className="saker-product-field w-full px-4 py-2.5 text-sm placeholder-builder-muted font-builder transition-all"
                    />
                    <input
                        type="password" aria-label="Password" autoComplete="current-password"
                        placeholder="Password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        className="saker-product-field w-full px-4 py-2.5 text-sm placeholder-builder-muted font-builder transition-all"
                    />

                    <TurnstileWidget onToken={setCaptchaToken} resetKey={captchaAttempt} />

                    {error && (
                        <div className="flex items-center gap-2 text-xs text-red-400 font-builder">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>{error}</span>
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        className="flex min-h-10 items-center justify-center gap-2 rounded-lg bg-builder-accent px-4 text-sm font-builder font-semibold text-white transition-colors hover:bg-builder-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {loading ? (
                            <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                            </svg>
                        ) : (
                            <LogIn className="w-4 h-4" />
                        )}
                        <span>{loading ? 'Signing in…' : 'Sign In'}</span>
                    </button>
                </form>

                <p className="mt-4 text-xs text-builder-muted text-center font-builder">
                    Use the same account as your Saker mobile app.
                </p>
            </div>
        </div>
    );
};

/* ─── Guest Send Modal ─────────────────────────────────────────── */

/** Shown to a signed-out visitor who presses Send to Device. */
const GuestSendModal: React.FC<{
    open: boolean;
    onClose: () => void;
    onSignIn: () => void;
    signInAvailable: boolean;
}> = ({ open, onClose, onSignIn, signInAvailable }) => {
    const panelRef=useRef<HTMLDivElement>(null);
    const dialogId=useId();
    useDialogFocus(open,panelRef,onClose,false);
    if (!open) return null;

    return (
        <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
            <div
                ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={dialogId} tabIndex={-1}
                className="saker-product-dialog max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto overscroll-contain p-6"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between mb-4">
                    <h3 id={dialogId} className="text-lg font-builder font-semibold text-builder-text">Send to your phone</h3>
                    <button onClick={onClose} className="rounded-lg p-2 text-builder-muted transition-colors hover:bg-white/5 hover:text-builder-text" aria-label="Close send to phone">
                        <X className="w-5 h-5" />
                    </button>
                </div>
                <p className="text-sm text-builder-muted font-builder">
                    Plans go to the Saker app through your free Saker account. Sign in or create one, then pick a start date.
                    Your plan stays right here while you do.
                </p>
                <div className="mt-5 flex flex-col gap-2">
                    <a
                        href={buildCreateAccountUrl('/builder')}
                        onClick={() => markPendingGuestSend()}
                        className="flex min-h-10 items-center justify-center gap-2 rounded-lg bg-builder-accent px-4 text-sm font-builder font-semibold text-white transition-colors hover:bg-builder-accent-hover"
                    >
                        <Smartphone className="w-4 h-4" />
                        <span>Create a free account</span>
                    </a>
                    <button
                        type="button"
                        disabled={!signInAvailable}
                        onClick={() => { markPendingGuestSend(); onSignIn(); }}
                        className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-builder-border px-4 text-sm font-builder font-semibold text-builder-text transition-colors hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        <LogIn className="w-4 h-4" />
                        <span>I already have an account</span>
                    </button>
                </div>
                <p className="mt-4 text-xs text-builder-muted text-center font-builder">
                    No account needed to keep building. Export saves a copy as a file.
                </p>
            </div>
        </div>
    );
};

/* ─── Send to Device Modal ─────────────────────────────────────── */

/** null when the plan has no calorie targets to send. */
type CalorieTargetsChoice = { replace: boolean; onChange: (replace: boolean) => void } | null;

const CalorieTargetsCheckbox: React.FC<{ choice: CalorieTargetsChoice; disabled: boolean }> = ({ choice, disabled }) => choice && (
    <label className="flex cursor-pointer items-start gap-2 text-sm font-builder text-builder-text">
        <input
            type="checkbox"
            checked={choice.replace}
            disabled={disabled}
            onChange={(event) => choice.onChange(event.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-builder-accent"
        />
        <span>
            Also replace my calorie targets
            <span className="block text-xs text-builder-muted">Leave this off to keep the targets you have in the app.</span>
        </span>
    </label>
);

const SendToDeviceModal: React.FC<{
    open: boolean;
    onClose: () => void;
    onSend: (startDate: string) => void;
    sending: boolean;
    calorieTargets: CalorieTargetsChoice;
}> = ({ open, onClose, onSend, sending, calorieTargets }) => {
    const [startDate, setStartDate] = useState(() => {
        return getCurrentDateString(); // default to today in the browser's local timezone
    });

    const panelRef=useRef<HTMLDivElement>(null);
    const dialogId=useId();
    useDialogFocus(open,panelRef,onClose,sending);
    if (!open) return null;

    return (
        <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={sending ? undefined : onClose}>
            <div
                ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={dialogId} tabIndex={-1}
                className="saker-product-dialog max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto overscroll-contain p-6"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between mb-6">
                    <h3 id={dialogId} className="text-lg font-builder font-semibold text-builder-text">Send to Device</h3>
                    <button disabled={sending} onClick={onClose} className="rounded-lg p-2 text-builder-muted transition-colors hover:bg-white/5 hover:text-builder-text" aria-label="Close send to device">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="flex flex-col gap-4">
                    <div>
                        <label className="block text-xs font-builder font-medium text-builder-muted mb-1.5">
                            Plan Start Date
                        </label>
                        <input
                            type="date" aria-label="Plan start date" disabled={sending}
                            value={startDate}
                            onChange={(e) => setStartDate(e.target.value)}
                            className="saker-product-field w-full px-4 py-2.5 text-sm font-builder transition-all"
                        />
                    </div>

                    <p className="text-xs text-builder-muted font-builder">
                        This will replace your current plan on the mobile app. Day 1 of your plan will be scheduled for the date above.
                    </p>

                    <CalorieTargetsCheckbox choice={calorieTargets} disabled={sending} />

                    <button
                        onClick={() => onSend(startDate)}
                        disabled={sending || !startDate}
                        className="flex min-h-10 items-center justify-center gap-2 rounded-lg bg-builder-accent px-4 text-sm font-builder font-semibold text-white transition-colors hover:bg-builder-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {sending ? (
                            <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                            </svg>
                        ) : (
                            <Smartphone className="w-4 h-4" />
                        )}
                        <span>{sending ? 'Sending…' : 'Send to Mobile App'}</span>
                    </button>
                </div>
            </div>
        </div>
    );
};

const LoadedPlanSendChoiceModal: React.FC<{
    open: boolean;
    onClose: () => void;
    onUpdateCurrent: () => void;
    onSendAsNew: () => void;
    sending: boolean;
    calorieTargets: CalorieTargetsChoice;
}> = ({ open, onClose, onUpdateCurrent, onSendAsNew, sending, calorieTargets }) => {
    const panelRef=useRef<HTMLDivElement>(null);
    const dialogId=useId();
    useDialogFocus(open,panelRef,onClose,sending);
    if (!open) return null;

    return (
        <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={sending ? undefined : onClose}>
            <div
                ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={dialogId} tabIndex={-1}
                className="saker-product-dialog max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto overscroll-contain p-6"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between mb-6">
                    <h3 id={dialogId} className="text-lg font-builder font-semibold text-builder-text">Send to Device</h3>
                    <button
                        onClick={onClose}
                        disabled={sending}
                        className="rounded-lg p-2 text-builder-muted transition-colors hover:bg-white/5 hover:text-builder-text disabled:cursor-not-allowed disabled:opacity-60"
                        aria-label="Close send to device choice"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="flex flex-col gap-4">
                    <p className="text-sm text-builder-muted font-builder">
                        This draft matches the plan currently loaded on your device.
                    </p>

                    <CalorieTargetsCheckbox choice={calorieTargets} disabled={sending} />

                    <button
                        onClick={onUpdateCurrent}
                        disabled={sending}
                        className="flex min-h-10 items-center justify-center gap-2 rounded-lg bg-builder-accent px-4 text-sm font-builder font-semibold text-white transition-colors hover:bg-builder-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {sending ? (
                            <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                            </svg>
                        ) : (
                            <RefreshCw className="w-4 h-4" />
                        )}
                        <span>{sending ? 'Updating…' : 'Update current plan'}</span>
                    </button>

                    <button
                        onClick={onSendAsNew}
                        disabled={sending}
                        className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-4 text-sm font-builder font-semibold text-builder-text transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        <Smartphone className="w-4 h-4" />
                        <span>Send as new plan</span>
                    </button>

                    <p className="text-xs text-builder-muted font-builder">
                        Updating the current plan keeps the device plan&apos;s original start date. Sending as new uses the existing new-plan flow.
                    </p>
                </div>
            </div>
        </div>
    );
};

/* ─── Import Modal ─────────────────────────────────────────────── */

const ImportModal: React.FC<{
    open: boolean;
    onClose: () => void;
    onImport: (jsonStr: string) => Promise<void>;
    addToast: (type: 'success' | 'error', message: string) => void;
}> = ({ open, onClose, onImport, addToast }) => {
    const [tab, setTab] = useState<'paste' | 'file'>('paste');
    const [pasteText, setPasteText] = useState('');
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [dragOver, setDragOver] = useState(false);
    const [importing, setImporting] = useState(false);

    const panelRef=useRef<HTMLDivElement>(null);
    const dialogId=useId();
    useDialogFocus(open,panelRef,onClose,importing);
    if (!open) return null;

    const handlePasteImport = async () => {
        const text = pasteText.trim();
        if (!text) return;
        // Same 10 MB ceiling as file upload — prevents OOM from massive paste
        if (text.length > 10 * 1024 * 1024) {
            addToast('error', 'Pasted text is too large (max 10 MB).');
            return;
        }
        setImporting(true);
        try {
            await onImport(text);
            setPasteText('');
        } finally {
            setImporting(false);
        }
    };

    const handleFileSelected = (file: File) => {
        // Reject files over 10 MB to prevent browser OOM
        if (file.size > 10 * 1024 * 1024) {
            addToast('error', 'File too large (max 10 MB).');
            return;
        }
        const reader = new FileReader();
        reader.onload = async () => {
            setImporting(true);
            try {
                await onImport(reader.result as string);
            } finally {
                setImporting(false);
            }
        };
        reader.onerror = () => {
            addToast('error', 'Could not read the file. Please try again.');
        };
        reader.readAsText(file);
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        e.target.value = '';
        handleFileSelected(file);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) handleFileSelected(file);
    };

    return (
        <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={importing ? undefined : onClose}>
            <div
                ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={dialogId} tabIndex={-1}
                className="saker-product-dialog max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto overscroll-contain"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
                    <h3 id={dialogId} className="text-base font-builder font-semibold text-builder-text">Import Plan</h3>
                    <button disabled={importing} onClick={onClose} className="rounded-lg p-2 text-builder-muted transition-colors hover:bg-white/5 hover:text-builder-text" aria-label="Close import plan">
                        <X className="w-4 h-4" />
                    </button>
                </div>

                {/* Tabs */}
                <div className="flex border-b border-white/10 bg-white/[0.02]">
                    <button
                        onClick={() => setTab('paste')}
                        className={`flex-1 flex items-center justify-center gap-2 px-4 py-3 text-sm font-builder font-medium transition-all cursor-pointer ${
                            tab === 'paste'
                                ? 'text-builder-accent border-b-2 border-builder-accent bg-builder-accent/5'
                                : 'text-builder-muted hover:text-builder-text'
                        }`}
                    >
                        <ClipboardPaste className="w-4 h-4" />
                        Paste Text
                    </button>
                    <button
                        onClick={() => setTab('file')}
                        className={`flex-1 flex items-center justify-center gap-2 px-4 py-3 text-sm font-builder font-medium transition-all cursor-pointer ${
                            tab === 'file'
                                ? 'text-builder-accent border-b-2 border-builder-accent bg-builder-accent/5'
                                : 'text-builder-muted hover:text-builder-text'
                        }`}
                    >
                        <FileUp className="w-4 h-4" />
                        Upload File
                    </button>
                </div>

                <div className="px-6 py-5">
                    {tab === 'paste' ? (
                        <div className="space-y-3">
                            <p className="text-xs text-builder-muted font-builder">
                                Paste the JSON output from ChatGPT (or any LLM) below.
                            </p>
                            <textarea
                                value={pasteText}
                                onChange={(e) => setPasteText(e.target.value)}
                                placeholder='{\n  "name": "My Plan",\n  "sessions": [...]\n}'
                                className="saker-product-field h-48 w-full resize-none p-3 font-mono text-xs placeholder:text-builder-muted/40 transition-colors"
                            />
                            <div className="flex justify-end">
                                <button
                                    onClick={handlePasteImport}
                                    disabled={!pasteText.trim() || importing}
                                    className={`flex min-h-10 items-center gap-2 rounded-lg px-5 text-sm font-builder font-semibold transition-colors ${
                                        pasteText.trim() && !importing
                                            ? 'bg-builder-accent hover:bg-builder-accent-hover text-white cursor-pointer'
                                            : 'bg-builder-surface text-builder-muted border border-builder-border cursor-not-allowed'
                                    }`}
                                >
                                    <Upload className="w-4 h-4" />
                                    {importing ? 'Importing…' : 'Import'}
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <p className="text-xs text-builder-muted font-builder">
                                Upload a <code className="px-1 py-0.5 rounded bg-builder-surface text-builder-accent text-xs font-mono">.saker</code> or <code className="px-1 py-0.5 rounded bg-builder-surface text-builder-accent text-xs font-mono">.json</code> file.
                            </p>
                            <div
                                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                                onDragLeave={() => setDragOver(false)}
                                onDrop={handleDrop}
                                onClick={() => fileInputRef.current?.click()}
                                className={`flex cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed p-10 transition-colors ${
                                    dragOver
                                        ? 'border-builder-accent bg-builder-accent/5'
                                        : 'border-builder-border hover:border-builder-accent/50 hover:bg-builder-surface/50'
                                }`}
                            >
                                <FileUp className={`w-8 h-8 ${dragOver ? 'text-builder-accent' : 'text-builder-muted'}`} />
                                <span className="text-sm text-builder-muted font-builder">
                                    {dragOver ? 'Drop file here' : 'Click to browse or drag & drop'}
                                </span>
                            </div>
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept=".saker,.json"
                                onChange={handleFileChange}
                                className="hidden"
                            />
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

const BuilderSettingsModal: React.FC<{
    open: boolean;
    onClose: () => void;
    userId: string | null;
}> = ({ open, onClose, userId }) => {
    const builderSettings = useBuilderStore((s) => s.builderSettings);
    const setBuilderSettings = useBuilderStore((s) => s.setBuilderSettings);
    const [query, setQuery] = useState('');
    const [catalogOptions, setCatalogOptions] = useState<Awaited<ReturnType<typeof loadApprovedExerciseCatalog>>['options']>([]);
    const [loadingCatalog, setLoadingCatalog] = useState(false);
    const [catalogError, setCatalogError] = useState('');
    const [legacyOwner,setLegacyOwner]=useState<string|null>(null);
    const [legacyStatus,setLegacyStatus]=useState('');

    useEffect(() => {
        if (!open) {
            setQuery('');
            setLegacyOwner(null);setLegacyStatus('');
            return;
        }

        if (!userId) {
            setCatalogOptions([]);
            setCatalogError('');
            setLoadingCatalog(false);
            return;
        }

        let cancelled = false;
        setLoadingCatalog(true);
        setCatalogError('');

        loadApprovedExerciseCatalog(supabase as any, userId)
            .then((catalog) => {
                if (!cancelled) {
                    setCatalogOptions(catalog.options);
                }
            })
            .catch((error: any) => {
                if (!cancelled) {
                    setCatalogError(error?.message || 'Failed to load your approved exercise catalog.');
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setLoadingCatalog(false);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [open, userId]);

    const hiddenExerciseSet = useMemo(() => new Set(builderSettings.hiddenExerciseKeys), [builderSettings.hiddenExerciseKeys]);
    const equipmentOptions = useMemo(() => getApprovedExerciseEquipmentOptions(catalogOptions), [catalogOptions]);
    const hiddenExercises = useMemo(() => (
        builderSettings.hiddenExerciseKeys.map((key) => {
            const match = catalogOptions.find((option) => buildExerciseSourceKey(option) === key);
            return {
                key,
                label: match ? `${match.displayLabel}${match.equipmentLabel ? ` (${match.equipmentLabel})` : ''}` : key,
            };
        })
    ), [builderSettings.hiddenExerciseKeys, catalogOptions]);
    const searchResults = useMemo(() => (
        searchApprovedExerciseOptions(catalogOptions, query)
            .filter((option) => !hiddenExerciseSet.has(buildExerciseSourceKey(option)))
            .slice(0, 12)
    ), [catalogOptions, hiddenExerciseSet, query]);

    const toggleEquipment = (value: string) => {
        const nextFilteredEquipment = builderSettings.filteredEquipment.includes(value)
            ? builderSettings.filteredEquipment.filter((entry) => entry !== value)
            : [...builderSettings.filteredEquipment, value];
        setBuilderSettings({ filteredEquipment: nextFilteredEquipment });
    };

    const addHiddenExercise = (key: string) => {
        if (hiddenExerciseSet.has(key)) {
            return;
        }
        setBuilderSettings({
            hiddenExerciseKeys: [...builderSettings.hiddenExerciseKeys, key],
        });
    };

    const removeHiddenExercise = (key: string) => {
        setBuilderSettings({
            hiddenExerciseKeys: builderSettings.hiddenExerciseKeys.filter((entry) => entry !== key),
        });
    };

    const panelRef=useRef<HTMLDivElement>(null);
    const dialogId=useId();
    useDialogFocus(open,panelRef,onClose,false);
    if (!open) return null;

    return (
        <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
            <div
                ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={dialogId} tabIndex={-1}
                className="saker-product-dialog flex max-h-[calc(100dvh-2rem)] w-full max-w-3xl flex-col overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
                    <div>
                        <h3 id={dialogId} className="text-base font-builder font-semibold text-builder-text">Builder Settings</h3>
                        <p className="mt-1 text-xs font-builder text-builder-muted">Local to this browser. These settings do not change the mobile app.</p>
                    </div>
                    <button onClick={onClose} className="rounded-lg p-2 text-builder-muted transition-colors hover:bg-white/5 hover:text-builder-text" aria-label="Close builder settings">
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <div className="grid min-h-0 gap-6 overflow-y-auto px-6 py-5 lg:grid-cols-[1fr_1fr]">
                    <section className="space-y-4">
                        <div className="saker-product-panel p-4">
                            <p className="text-sm font-semibold text-builder-text">Recover older browser routines</p>
                            <p className="mt-2 text-xs leading-6 text-builder-muted">Use the same browser profile and Builder address where you saved them. Older versions shared routines on that browser. Import them only if they belong to you; originals stay untouched and current routines are never overwritten.</p>
                            <button type="button" disabled={!userId} onClick={()=>setLegacyOwner(userId)} className="mt-3 rounded-lg border border-builder-border px-3 py-2 text-xs text-builder-text disabled:opacity-50">Import my older routines</button>
                            {!userId?<p className="mt-2 text-xs text-builder-muted">Sign in to the intended account first.</p>:null}
                            {legacyStatus?<p role="status" className="mt-3 text-xs text-builder-text">{legacyStatus}</p>:null}
                        </div>
                        <div className="saker-product-panel p-4">
                            <div className="flex items-start justify-between gap-3">
                                <div>
                                    <p className="text-sm font-builder font-semibold text-builder-text">Show nutrition in builder</p>
                                    <p className="mt-1 text-xs font-builder text-builder-muted">
                                        Hides builder nutrition UI and excludes nutrition from AI prompts, import handling, export, and send-to-device.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setBuilderSettings({ nutritionEnabled: !builderSettings.nutritionEnabled })}
                                    className={`rounded-md border px-3 py-1 text-xs font-builder font-semibold transition-colors ${
                                        builderSettings.nutritionEnabled
                                            ? 'border-blue-400/40 bg-builder-accent text-white'
                                            : 'border-white/10 bg-white/[0.04] text-builder-muted'
                                    }`}
                                >
                                    {builderSettings.nutritionEnabled ? 'On' : 'Off'}
                                </button>
                            </div>
                        </div>

                        <div className="saker-product-panel p-4">
                            <p className="text-sm font-builder font-semibold text-builder-text">Equipment Filters</p>
                            <p className="mt-1 text-xs font-builder text-builder-muted">
                                Applies to exercise selection and AI generation only. Existing session rows are not removed.
                            </p>
                            <select
                                value={builderSettings.exerciseFilterMode}
                                onChange={(e) => setBuilderSettings({
                                    exerciseFilterMode: e.target.value as typeof builderSettings.exerciseFilterMode,
                                })}
                                className="saker-product-field mt-3 w-full px-3 py-2 text-sm font-builder"
                            >
                                <option value="all">All equipment</option>
                                <option value="exclude_equipment">Hide selected equipment</option>
                                <option value="include_only_equipment">Allow only selected equipment</option>
                            </select>
                            <div className="mt-3 flex flex-wrap gap-2">
                                {equipmentOptions.length > 0 ? equipmentOptions.map((option) => {
                                    const active = builderSettings.filteredEquipment.includes(option.value);
                                    return (
                                        <button
                                            key={option.value}
                                            type="button"
                                            onClick={() => toggleEquipment(option.value)}
                                            className={`rounded-md border px-3 py-1 text-xs font-builder transition-colors ${
                                                active
                                                    ? 'border-builder-accent bg-builder-accent/15 text-builder-accent'
                                                    : 'border-builder-border bg-builder-bg text-builder-text-secondary'
                                            }`}
                                        >
                                            {option.label}
                                        </button>
                                    );
                                }) : (
                                    <p className="text-xs font-builder text-builder-muted">
                                        {userId ? (loadingCatalog ? 'Loading equipment options…' : 'No catalog equipment options available yet.') : 'Sign in to load your catalog equipment.'}
                                    </p>
                                )}
                            </div>
                        </div>
                    </section>

                    <section className="space-y-4">
                        <div className="saker-product-panel p-4">
                            <p className="text-sm font-builder font-semibold text-builder-text">Hidden Exercises</p>
                            <p className="mt-1 text-xs font-builder text-builder-muted">
                                Hidden exercises are removed from the add-exercise list and AI prompt catalog, but existing session rows remain.
                            </p>

                            {userId ? (
                                <>
                                    <div className="mt-3 flex items-center gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-2">
                                        <Search className="h-4 w-4 text-builder-muted" />
                                        <input
                                            type="text"
                                            value={query}
                                            onChange={(e) => setQuery(e.target.value)}
                                            placeholder="Search approved exercises…"
                                            className="w-full bg-transparent text-sm text-builder-text font-builder outline-none placeholder:text-builder-muted"
                                        />
                                    </div>
                                    {catalogError ? (
                                        <p className="mt-3 text-xs font-builder text-red-300">{catalogError}</p>
                                    ) : null}
                                    <div className="mt-3 max-h-56 space-y-2 overflow-y-auto pr-1">
                                        {loadingCatalog ? (
                                            <p className="text-xs font-builder text-builder-muted">Loading approved exercises…</p>
                                        ) : searchResults.length > 0 ? searchResults.map((option) => {
                                            const sourceKey = buildExerciseSourceKey(option);
                                            return (
                                                <button
                                                    key={sourceKey}
                                                    type="button"
                                                    onClick={() => addHiddenExercise(sourceKey)}
                                                    className="w-full rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-left transition-colors hover:border-builder-accent/40 hover:bg-white/[0.04]"
                                                >
                                                    <p className="text-sm font-builder text-builder-text">{option.displayLabel}</p>
                                                    {option.equipmentLabel ? (
                                                        <p className="mt-1 text-xs font-builder text-builder-muted">{option.equipmentLabel}</p>
                                                    ) : null}
                                                </button>
                                            );
                                        }) : (
                                            <p className="text-xs font-builder text-builder-muted">
                                                {query.trim() ? 'No approved exercises matched this search.' : 'Search to hide individual approved exercises.'}
                                            </p>
                                        )}
                                    </div>
                                </>
                            ) : (
                                <p className="mt-3 text-xs font-builder text-builder-muted">
                                    Sign in to manage hidden individual exercises from your approved catalog.
                                </p>
                            )}
                        </div>

                        <div className="saker-product-panel p-4">
                            <div className="flex items-center justify-between gap-3">
                                <p className="text-sm font-builder font-semibold text-builder-text">Currently Hidden</p>
                                <span className="text-xs font-builder text-builder-muted">{hiddenExercises.length}</span>
                            </div>
                            <div className="mt-3 flex flex-wrap gap-2">
                                {hiddenExercises.length > 0 ? hiddenExercises.map((exercise) => (
                                    <button
                                        key={exercise.key}
                                        type="button"
                                        onClick={() => removeHiddenExercise(exercise.key)}
                                        className="inline-flex items-center gap-2 rounded-md border border-builder-accent/30 bg-builder-accent/10 px-3 py-1 text-xs font-builder text-builder-accent"
                                    >
                                        <Check className="h-3 w-3" />
                                        <span>{exercise.label}</span>
                                        <X className="h-3 w-3" />
                                    </button>
                                )) : (
                                    <p className="text-xs font-builder text-builder-muted">No individual exercises are hidden.</p>
                                )}
                            </div>
                        </div>
                    </section>
                </div>
            </div>
            <ConfirmDialog open={legacyOwner!==null} title="Recover your older routines?" description="Only copy routines that belong to you from this shared browser. Originals and current account routines stay unchanged." confirmLabel="Copy my routines" onClose={()=>setLegacyOwner(null)} onConfirm={()=>{if(legacyOwner)setLegacyStatus(useBuilderStore.getState().recoverLegacyRoutines(legacyOwner));setLegacyOwner(null);}}/>
        </div>
    );
};

function getAttachmentFilename(response: Response): string {
    const disposition = response.headers.get('Content-Disposition') ?? response.headers.get('content-disposition') ?? '';
    const quotedMatch = disposition.match(/filename="([^"]+)"/i);
    const bareMatch = disposition.match(/filename=([^;]+)/i);
    const filename = (quotedMatch?.[1] ?? bareMatch?.[1] ?? '').trim();
    if (!filename) {
        return 'saker-athlete-profile.json';
    }

    return filename.replace(/[\\/]/g, '-');
}

/* ─── Builder Header ───────────────────────────────────────────── */

type BuilderHeaderProps = {
    focusMode?: boolean;
    onGenerateAI?: () => void;
    /** Opens or closes the Builder's assistant drawer. */
    onToggleAssistant?: () => void;
    assistantOpen?: boolean;
    onFocusModeChange?: (enabled: boolean) => void;
    onPlanSaved?: () => void;
    showAuthAction?: boolean;
    /** True when the draft differs from the last loaded or sent plan. */
    hasUnsavedChanges?: boolean;
    /** Phones only: hide the header while the planner is scrolled down, to give it the screen. */
    phoneCollapsed?: boolean;
};

/**
 * Keeps the Builder toolbar on one row: picks the least compact stage
 * (0 = every label, 4 = icons only; see .builder-command-bar[data-compact] in
 * globals.css) whose zones fit the bar's width. Measured, because the label
 * widths depend on the visitor's system font. Until this runs, container
 * queries make a first guess.
 */
const COMPACT_STAGES = 4;
function fitToolbar(element: HTMLElement | null) {
    if (!element) return;
    const zones = Array.from(element.children) as HTMLElement[];
    const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
    for (let stage = 0; stage <= COMPACT_STAGES; stage += 1) {
        element.dataset.compact = String(stage);
        const needed = zones.reduce((sum, zone) => sum + zone.offsetWidth, 0) + gap * Math.max(0, zones.length - 1);
        if (needed <= element.clientWidth) return;
    }
}

function useToolbarCompaction(bar: React.RefObject<HTMLDivElement | null>, contentKey: string) {
    useLayoutEffect(() => {
        fitToolbar(bar.current);
    }, [bar, contentKey]);

    useEffect(() => {
        const element = bar.current;
        if (!element || typeof ResizeObserver === 'undefined') return;
        let width = element.clientWidth;
        const observer = new ResizeObserver(() => {
            // Only the bar's own width matters; a stage change alters its height, not its width.
            if (element.clientWidth === width) return;
            width = element.clientWidth;
            fitToolbar(element);
        });
        observer.observe(element);
        // Web fonts or late layout can change label widths after the first fit.
        void document.fonts?.ready.then(() => fitToolbar(element));
        return () => observer.disconnect();
    }, [bar]);
}

const BuilderToolbarGroup: React.FC<{
    label: string;
    children: React.ReactNode;
}> = ({ label, children }) => (
    <div className="builder-action-group" role="group" aria-label={label}>
        <span className="builder-action-group-label">{label}</span>
        {children}
    </div>
);

const BuilderHeader: React.FC<BuilderHeaderProps> = ({
    focusMode = false,
    onGenerateAI = () => undefined,
    onToggleAssistant,
    assistantOpen = false,
    onFocusModeChange = () => undefined,
    onPlanSaved = () => undefined,
    showAuthAction = true,
    hasUnsavedChanges = false,
    phoneCollapsed = false,
}) => {
    const [confirmLoadPlanOpen, setConfirmLoadPlanOpen] = useState(false);
    const name = useBuilderStore((s) => s.name);
    const description = useBuilderStore((s) => s.description);
    const sessions = useBuilderStore((s) => s.sessions);
    const weekCount = useBuilderStore((s) => s.weekCount);
    const nutritionTargets = useBuilderStore((s) => s.nutritionTargets);
    const builderSettings = useBuilderStore((s) => s.builderSettings);
    const exerciseSelectionsBySession = useBuilderStore((s) => s.exerciseSelectionsBySession);
    const planStartDate = useBuilderStore((s) => s.planStartDate);
    const planTimezone = useBuilderStore((s) => s.planTimezone);
    const loadedDeviceProgramId = useBuilderStore((s) => s.loadedDeviceProgramId);
    const loadedDeviceRevision = useBuilderStore((s) => s.loadedDeviceRevision);
    const loadedDeviceSessionIdentityByBuilderSessionId = useBuilderStore((s) => s.loadedDeviceSessionIdentityByBuilderSessionId);
    const completedActivitiesEnabled = useBuilderStore((s) => s.completedActivitiesEnabled);
    const completedActivitiesLoading = useBuilderStore((s) => s.completedActivitiesLoading);
    const completedActivities = useBuilderStore((s) => s.completedActivities);
    const setName = useBuilderStore((s) => s.setName);
    const setDescription = useBuilderStore((s) => s.setDescription);
    const exportSakerJSON = useBuilderStore((s) => s.exportSakerJSON);
    const importSakerJSON = useBuilderStore((s) => s.importSakerJSON);
    const setCompletedActivitiesEnabled = useBuilderStore((s) => s.setCompletedActivitiesEnabled);
    const setCompletedActivitiesLoading = useBuilderStore((s) => s.setCompletedActivitiesLoading);
    const setCompletedActivities = useBuilderStore((s) => s.setCompletedActivities);
    const clearCompletedActivities = useBuilderStore((s) => s.clearCompletedActivities);

    const { user, loading: authLoading, signOut, authError, isConfigured } = useAuth();

    const [toasts, setToasts] = useState<ToastMessage[]>([]);
    const [authModalOpen, setAuthModalOpen] = useState(false);
    const [sendModalOpen, setSendModalOpen] = useState(false);
    const [guestSendModalOpen, setGuestSendModalOpen] = useState(false);
    const [loadedPlanChoiceModalOpen, setLoadedPlanChoiceModalOpen] = useState(false);
    const [importModalOpen, setImportModalOpen] = useState(false);
    const [settingsModalOpen, setSettingsModalOpen] = useState(false);
    const [sending, setSending] = useState(false);
    const [checkingLoadedPlan, setCheckingLoadedPlan] = useState(false);
    const [checkingPlanErrors, setCheckingPlanErrors] = useState(false);
    const [exportingAthleteProfile, setExportingAthleteProfile] = useState(false);
    const [exportWarning,setExportWarning]=useState<string|null>(null);
    const [loadingPlan, setLoadingPlan] = useState(false);
    const [reviewModalOpen, setReviewModalOpen] = useState(false);
    const [reviewIssues, setReviewIssues] = useState<CompilePlanIssue[]>([]);
    const currentBasicIssueCount = useMemo(() => validateBuilderPlanBasics({
        name,
        sessions,
    }).length, [name, sessions]);
    const currentPlanIssueCount = reviewIssues.length || currentBasicIssueCount;
    const completedActivityCount = completedActivitiesEnabled ? completedActivities.length : 0;

    const addToast = useCallback((tone: 'success' | 'error', message: string) => {
        const id = ++_toastId;
        setToasts((prev) => [...prev, { id, tone, message }]);
        setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 5000);
    }, []);

    const dismissToast = (id: number) => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
    };

    const refreshCompletedActivities = useCallback(async () => {
        if (!user) return;

        if (!planStartDate) {
            clearCompletedActivities();
            setCompletedActivitiesEnabled(false);
            addToast('error', 'Load a device plan before showing completed activities.');
            return;
        }

        if (!isValidPlanDateString(planStartDate)) {
            clearCompletedActivities();
            setCompletedActivitiesEnabled(false);
            addToast('error', 'Load a device plan with a valid start date before showing completed activities.');
            return;
        }

        setCompletedActivitiesLoading(true);
        try {
            const activities = await loadCompletedPlannerActivities({
                client: supabase as any,
                userId: user.id,
                lookbackDate: planStartDate,
                timeZone: planTimezone,
            });
            setCompletedActivities(activities);
        } catch (error: any) {
            clearCompletedActivities();
            addToast('error', error?.message || 'Unable to load completed activities right now.');
        } finally {
            setCompletedActivitiesLoading(false);
        }
    }, [
        addToast,
        clearCompletedActivities,
        planStartDate,
        planTimezone,
        setCompletedActivities,
        setCompletedActivitiesEnabled,
        setCompletedActivitiesLoading,
        user,
    ]);

    const handleCompletedActivitiesToggle = useCallback(() => {
        if (completedActivitiesEnabled) {
            setCompletedActivitiesEnabled(false);
            clearCompletedActivities();
            return;
        }

        if (!planStartDate) {
            clearCompletedActivities();
            addToast('error', 'Load a device plan before showing completed activities.');
            return;
        }

        setCompletedActivitiesEnabled(true);
        void refreshCompletedActivities();
    }, [
        addToast,
        clearCompletedActivities,
        completedActivitiesEnabled,
        planStartDate,
        refreshCompletedActivities,
        setCompletedActivitiesEnabled,
    ]);

    useEffect(() => {
        if (user) return;
        setCompletedActivitiesEnabled(false);
        setCompletedActivitiesLoading(false);
        clearCompletedActivities();
    }, [clearCompletedActivities, setCompletedActivitiesEnabled, setCompletedActivitiesLoading, user]);

    const handleExport = () => {
        const json = exportSakerJSON();
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${name || 'plan'}.saker`;
        a.click();
        URL.revokeObjectURL(url);
        onPlanSaved();
    };

    const handleAthleteProfileExport = useCallback(async () => {
        if (!user) return;
        setExportWarning(null);

        setExportingAthleteProfile(true);
        try {
            const response = await fetch('/api/athlete-profile/export', {
                method: 'POST',
                credentials: 'include',
            });

            if (!response.ok) {
                throw new Error('Export failed');
            }

            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = getAttachmentFilename(response);
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
            if(response.headers.get('X-Saker-Export-Status')==='partial')setExportWarning('The profile export downloaded, but some data was unavailable. Retry the export for a complete copy.');
        } catch {
            addToast('error', 'Unable to export athlete profile right now.');
        } finally {
            setExportingAthleteProfile(false);
        }
    }, [addToast, user]);

    const openReviewModal = useCallback((issues: CompilePlanIssue[]) => {
        setReviewIssues(issues);
        setReviewModalOpen(true);
    }, []);

    const collectCurrentPlanIssues = useCallback(async ({
        startDate,
        requireStartDate = false,
    }: {
        startDate?: string;
        requireStartDate?: boolean;
    } = {}): Promise<CompilePlanIssue[]> => {
        const basicIssues = validateBuilderPlanBasics({
            name,
            sessions,
            startDate,
            requireStartDate,
        });

        if (!user) {
            return basicIssues;
        }

        const approvedCatalog = await loadApprovedExerciseCatalog(supabase as any, user.id);
        const compileResult = compileBuilderPlan({
            sessions,
            selectionsBySession: exerciseSelectionsBySession,
            approvedCatalog,
        });

        if (compileResult.status !== 'ok') {
            return [...basicIssues, ...compileResult.issues];
        }

        return [
            ...basicIssues,
            ...validateCompiledPlanForPublish({
                draft: compileResult.draft,
                compiledSessions: compileResult.compiledPlan.sessions,
            }),
        ];
    }, [exerciseSelectionsBySession, name, sessions, user]);

    const showPlanIssuesOrToast = useCallback((issues: CompilePlanIssue[]) => {
        if (issues.length === 0) {
            addToast('success', 'No current plan errors found.');
            return false;
        }

        addToast('error', 'Resolve current plan errors before sending.');
        openReviewModal(issues);
        return true;
    }, [addToast, openReviewModal]);

    const handleImportJson = useCallback(async (
        jsonStr: string,
        startDate?: string,
        planTimezone?: string | null,
        loadedDeviceMetadata?: LoadedPlanFromSupabaseResult['loadedDeviceMetadata'],
    ) => {
        const result = await importSakerJSON(jsonStr, startDate, planTimezone, loadedDeviceMetadata);

        if (result.status === 'success') {
            addToast('success', `Plan "${useBuilderStore.getState().name}" imported successfully with ${useBuilderStore.getState().sessions.length} sessions.`);
            onPlanSaved();
            setImportModalOpen(false);
            return;
        }

        if (result.status === 'review') {
            addToast('error', 'Imported draft needs review before any lifting workout can finalize.');
            onPlanSaved();
            openReviewModal(result.issues);
            setImportModalOpen(false);
            return;
        }

        if (result.status === 'auth_required') {
            addToast('error', result.message);
            onPlanSaved();
            setImportModalOpen(false);
            return;
        }

        addToast('error', result.error);
    }, [addToast, importSakerJSON, onPlanSaved, openReviewModal]);

    const handleRecompileReview = useCallback(async () => {
        if (!user) {
            addToast('error', 'Sign in to resolve lifting exercises against your approved catalog.');
            return;
        }

        try {
            const approvedCatalog = await loadApprovedExerciseCatalog(supabase as any, user.id);
            const result = compileBuilderPlan({
                sessions: useBuilderStore.getState().sessions,
                selectionsBySession: useBuilderStore.getState().exerciseSelectionsBySession,
                approvedCatalog,
            });

            if (result.status === 'ok') {
                const publishIssues = validateCompiledPlanForPublish({
                    draft: result.draft,
                    compiledSessions: result.compiledPlan.sessions,
                });
                if (publishIssues.length > 0) {
                    setReviewIssues(publishIssues);
                    return;
                }

                setReviewModalOpen(false);
                setReviewIssues([]);
                addToast('success', 'All plan errors are resolved. You can send the plan when ready.');
                return;
            }

            if (result.status === 'review') {
                setReviewIssues(result.issues);
                return;
            }

            addToast('error', 'Sign in to resolve lifting exercises against your approved catalog.');
        } catch (error: any) {
            addToast('error', error?.message || 'Failed to re-run lifting exercise resolution.');
        }
    }, [addToast, user]);

    const handleReviewCurrentPlanErrors = useCallback(async () => {
        setCheckingPlanErrors(true);
        try {
            const issues = await collectCurrentPlanIssues();
            if (issues.length === 0) {
                addToast('success', 'No current plan errors found.');
                return;
            }

            openReviewModal(issues);
        } catch (error: any) {
            addToast('error', error?.message || 'Failed to check current plan errors.');
        } finally {
            setCheckingPlanErrors(false);
        }
    }, [addToast, collectCurrentPlanIssues, openReviewModal]);

    // A starter plan brings its own calorie targets; replacing the person's goal is their choice.
    const [targetsChoice, setTargetsChoice] = useState<{ targets: typeof nutritionTargets; replace: boolean } | null>(null);
    const hasCalorieTargets = builderSettings.nutritionEnabled && Object.keys(nutritionTargets).length > 0;
    const starterTargets = useMemo(() => hasOnlyStarterPlanTargets(nutritionTargets), [nutritionTargets]);
    const replaceTargets = targetsChoice?.targets === nutritionTargets ? targetsChoice.replace : !starterTargets;
    const calorieTargets: CalorieTargetsChoice = hasCalorieTargets
        ? { replace: replaceTargets, onChange: (replace) => setTargetsChoice({ targets: nutritionTargets, replace }) }
        : null;

    const handleSendToDevice = useCallback(async ({
        publishMode,
        startDate,
    }: {
        publishMode: 'create_new' | 'update_current';
        startDate?: string;
    }) => {
        if (!user) return;
        // A response belongs to the workspace that sent it; another tab can switch accounts mid-request.
        const initiatingOwner = useBuilderStore.getState().workspaceOwner;
        const ownerChanged = () => useBuilderStore.getState().workspaceOwner !== initiatingOwner;
        setSending(true);
        try {
            const preflightIssues = await collectCurrentPlanIssues({
                startDate,
                requireStartDate: publishMode === 'create_new',
            });
            if (ownerChanged()) return;
            if (preflightIssues.length > 0) {
                setSendModalOpen(false);
                setLoadedPlanChoiceModalOpen(false);
                showPlanIssuesOrToast(preflightIssues);
                return;
            }

            const publishInput = {
                name: name || 'Untitled Plan', description: description || 'Created with Saker Builder',sessions,weekCount,
                ...(startDate ? {startDate} : {}),
                ...(builderSettings.nutritionEnabled && (replaceTargets || !hasCalorieTargets) ? {nutritionTargets} : {}),exerciseSelectionsBySession,publishMode,
                ...(publishMode === 'update_current' && loadedDeviceProgramId != null ? {
                    loadedDeviceProgramId,loadedDeviceRevision:loadedDeviceRevision ?? undefined,loadedDeviceSessionIdentityByBuilderSessionId,
                } : {}),
            };
            const requestId = useBuilderStore.getState().getPublishRequestId(JSON.stringify(publishInput));
            const response = await fetch('/api/builder/publish', {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({...publishInput,requestId}),
            });
            const result = await response.json();

            if (ownerChanged()) {
                addToast('error', 'Your account changed while this plan was sending. This workspace was not updated.');
                setSendModalOpen(false);
                setLoadedPlanChoiceModalOpen(false);
                return;
            }

            if (!response.ok) {
                throw new Error(result?.error || 'Failed to send plan to device.');
            }

            if (result.status === 'saved') {
                useBuilderStore.setState({loadedDeviceProgramId:result.programId,loadedDeviceRevision:result.revision,
                    loadedDeviceSessionIdentityByBuilderSessionId:result.sessionIdentityByClientId,
                    ...(startDate ? {planStartDate:startDate} : {})});
                addToast('success', 'Plan sent to your device! Open the Saker app to sync.');
                onPlanSaved();
                setSendModalOpen(false);
                setLoadedPlanChoiceModalOpen(false);
                return;
            }

            if (result.status === 'review') {
                addToast('error', 'Save blocked. Resolve the current plan errors before sending this plan.');
                openReviewModal(result.issues);
                setSendModalOpen(false);
                setLoadedPlanChoiceModalOpen(false);
                return;
            }

            if (result.status === 'update_current_blocked') {
                addToast('error', result.message);
                setLoadedPlanChoiceModalOpen(false);
                return;
            }

            addToast('error', result.message);
        } catch (err: any) {
            addToast('error', err.message || 'Failed to send plan to device.');
        } finally {
            setSending(false);
        }
    }, [
        addToast,
        collectCurrentPlanIssues,
        exerciseSelectionsBySession,
        loadedDeviceProgramId,
        loadedDeviceRevision,
        loadedDeviceSessionIdentityByBuilderSessionId,
        name,
        openReviewModal,
        showPlanIssuesOrToast,
        sessions,
        user,
        weekCount,
        description,
        builderSettings.nutritionEnabled,
        nutritionTargets,
        replaceTargets,
        hasCalorieTargets,
        onPlanSaved,
    ]);

    const handleSendButtonClick = useCallback(async () => {
        const issues = await collectCurrentPlanIssues();
        if (showPlanIssuesOrToast(issues)) {
            return;
        }

        if (!user || loadedDeviceProgramId == null) {
            setSendModalOpen(true);
            return;
        }

        setCheckingLoadedPlan(true);
        try {
            const { data: activeProgram, error } = await supabase
                .from('training_programs')
                .select('id')
                .eq('user_id', user.id)
                .eq('is_active', true)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();

            if (!error && activeProgram?.id === loadedDeviceProgramId) {
                setLoadedPlanChoiceModalOpen(true);
                return;
            }

            if (error) {
                addToast('error', 'Could not verify the current device plan. You can still send this draft as a new plan.');
            }

            setSendModalOpen(true);
        } finally {
            setCheckingLoadedPlan(false);
        }
    }, [addToast, collectCurrentPlanIssues, loadedDeviceProgramId, showPlanIssuesOrToast, user]);

    // A guest who pressed Send to Device and then signed in picks up where they left off.
    useEffect(() => {
        if (authLoading || !user || !hasPendingGuestSend()) return;
        clearPendingGuestSend();
        // After this render, so the restored draft is in place before the plan check runs.
        const timer = window.setTimeout(() => void handleSendButtonClick(), 0);
        return () => window.clearTimeout(timer);
    }, [authLoading, handleSendButtonClick, user]);

    const handleSendAsNewPlan = useCallback(() => {
        setLoadedPlanChoiceModalOpen(false);
        setSendModalOpen(true);
    }, []);

    // Loading replaces the whole draft, so ask first when it has unsaved edits.
    const handleLoadPlan = () => {
        if (!user) return;
        if (hasUnsavedChanges) {
            setConfirmLoadPlanOpen(true);
            return;
        }
        void loadPlanNow();
    };

    const loadPlanNow = async () => {
        if (!user) return;
        setLoadingPlan(true);
        try {
            const { importResult } = await loadDevicePlanIntoBuilder({ importSakerJSON });
            if (importResult.status === 'success') {
                addToast('success', `Plan "${useBuilderStore.getState().name}" imported successfully with ${useBuilderStore.getState().sessions.length} sessions.`);
                onPlanSaved();
                return;
            }

            if (importResult.status === 'review') {
                addToast('error', 'Imported draft needs review before any lifting workout can finalize.');
                onPlanSaved();
                openReviewModal(importResult.issues);
                return;
            }

            if (importResult.status === 'auth_required') {
                addToast('error', importResult.message);
                onPlanSaved();
                return;
            }

            addToast('error', importResult.error);
        } catch (err: any) {
            addToast('error', err.message || 'Failed to load plan from device.');
        } finally {
            setLoadingPlan(false);
        }
    };

    const handleBeforeSignOut = useCallback(() => {
        setAuthModalOpen(false);
        setSendModalOpen(false);
        setLoadedPlanChoiceModalOpen(false);
        setImportModalOpen(false);
        setSettingsModalOpen(false);
        setCheckingPlanErrors(false);
        setReviewModalOpen(false);
        setReviewIssues([]);
    }, []);

    const commandBarRef = useRef<HTMLDivElement>(null);
    useToolbarCompaction(commandBarRef, [
        authLoading, Boolean(user), user?.email ?? '', showAuthAction, Boolean(onToggleAssistant), assistantOpen, focusMode,
        loadingPlan, checkingLoadedPlan, checkingPlanErrors, exportingAthleteProfile, currentPlanIssueCount, completedActivityCount,
    ].join('|'));

    return (
        <>
            <SignedOutFlash message="You signed out of Saker Builder." />
            {exportWarning ? <p role="alert" className="border-b border-amber-300/20 bg-amber-300/10 px-4 py-3 text-sm text-amber-100">
                {exportWarning} <button type="button" onClick={()=>setExportWarning(null)} className="ml-2 underline">Dismiss</button>
            </p> : null}

            <header data-phone-collapsed={phoneCollapsed ? 'true' : undefined} className={`relative z-50 border-b border-white/10 bg-[#080b10]/95 px-3 py-2 backdrop-blur-xl sm:px-6 sm:py-3 ${phoneCollapsed ? 'max-sm:hidden' : ''}`}>
                <div className="flex flex-col gap-2 sm:gap-3">
                    <div ref={commandBarRef} className="builder-command-bar" aria-label="Builder plan actions">
                        <div className="builder-command-zone builder-command-zone-left">
                            <BuilderToolbarGroup label="Build">
                                <button
                                    type="button"
                                    onClick={() => setImportModalOpen(true)}
                                    aria-label="Import"
                                    className="builder-plan-action"
                                    title="Import plan"
                                >
                                    <Upload />
                                    <span>Import</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={onGenerateAI}
                                    aria-label="AI Generate"
                                    className="builder-plan-action"
                                    title="AI Generate"
                                >
                                    <Sparkles />
                                    <span>AI Generate</span>
                                </button>

                                {onToggleAssistant ? (
                                    <button
                                        type="button"
                                        onClick={onToggleAssistant}
                                        aria-label="Assistant"
                                        aria-pressed={assistantOpen}
                                        className={`builder-plan-action builder-plan-action-secondary ${assistantOpen ? 'builder-plan-action-completed-active' : ''}`}
                                        title="Ask the assistant to change your plan"
                                    >
                                        <Bot />
                                        <span>Assistant</span>
                                    </button>
                                ) : null}

                                {!authLoading && user ? (
                                    <button
                                        type="button"
                                        onClick={handleLoadPlan}
                                        disabled={loadingPlan}
                                        aria-label={loadingPlan ? 'Loading plan' : 'Load Plan'}
                                        className="builder-plan-action"
                                        title="Load your current plan from Saker"
                                    >
                                        <RefreshCw className={loadingPlan ? 'animate-spin' : ''} />
                                        <span>{loadingPlan ? 'Loading...' : 'Load Plan'}</span>
                                    </button>
                                ) : null}
                            </BuilderToolbarGroup>
                        </div>

                        {!authLoading && user ? (
                            <div className="builder-command-zone builder-command-zone-status">
                                <BuilderToolbarGroup label="Review">
                                    <button
                                        type="button"
                                        onClick={() => void handleReviewCurrentPlanErrors()}
                                        disabled={checkingPlanErrors || checkingLoadedPlan || sending}
                                        aria-label={`Errors ${currentPlanIssueCount}`}
                                        className="builder-plan-action builder-plan-action-status-danger"
                                        title="View current plan errors"
                                    >
                                        {checkingPlanErrors ? (
                                            <svg className="animate-spin" viewBox="0 0 24 24" fill="none">
                                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                            </svg>
                                        ) : (
                                            <AlertCircle />
                                        )}
                                        <span>{checkingPlanErrors ? 'Checking...' : 'Errors'}</span>
                                        <span className="builder-action-badge">{currentPlanIssueCount}</span>
                                    </button>

                                    <button
                                        type="button"
                                        onClick={handleCompletedActivitiesToggle}
                                        disabled={completedActivitiesLoading}
                                        aria-pressed={completedActivitiesEnabled}
                                        aria-label={`Completed ${completedActivityCount}`}
                                        className={`builder-plan-action builder-plan-action-status-success ${completedActivitiesEnabled ? 'builder-plan-action-completed-active' : ''}`}
                                        title="Show completed activities on the planner"
                                    >
                                        {completedActivitiesLoading ? (
                                            <svg className="animate-spin" viewBox="0 0 24 24" fill="none">
                                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                            </svg>
                                        ) : (
                                            <CheckCircle2 />
                                        )}
                                        <span>Completed</span>
                                        <span className="builder-action-badge">{completedActivityCount}</span>
                                    </button>
                                </BuilderToolbarGroup>
                            </div>
                        ) : null}

                        <div className="builder-command-zone builder-command-zone-right">
                            <BuilderToolbarGroup label="Output">
                                <button
                                    id="export-btn"
                                    type="button"
                                    onClick={handleExport}
                                    aria-label="Export"
                                    className="builder-plan-action builder-plan-action-primary"
                                    title="Export plan"
                                >
                                    <Download />
                                    <span>Export</span>
                                </button>

                                {!authLoading && user ? (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => void handleAthleteProfileExport()}
                                            disabled={exportingAthleteProfile}
                                            aria-label="Export Athlete Profile"
                                            className="builder-plan-action builder-plan-action-secondary"
                                            title="Export Athlete Profile"
                                        >
                                            {exportingAthleteProfile ? (
                                                <svg className="animate-spin" viewBox="0 0 24 24" fill="none">
                                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                                </svg>
                                            ) : (
                                                <Download />
                                            )}
                                            <span>{exportingAthleteProfile ? 'Exporting...' : 'Export Athlete Profile'}</span>
                                        </button>
                                    </>
                                ) : null}

                                {!authLoading && !user ? (
                                    <button
                                        type="button"
                                        onClick={() => setGuestSendModalOpen(true)}
                                        aria-label="Send to Device"
                                        className="builder-plan-action builder-plan-action-send"
                                        title="Sign in to send this plan to the Saker app"
                                    >
                                        <Smartphone />
                                        <span>Send to Device</span>
                                    </button>
                                ) : null}

                                {!authLoading && user ? (
                                    <button
                                        type="button"
                                        onClick={() => void handleSendButtonClick()}
                                        disabled={checkingLoadedPlan || checkingPlanErrors || sending}
                                        aria-label={checkingLoadedPlan ? 'Checking device plan' : 'Send to Device'}
                                        className="builder-plan-action builder-plan-action-send"
                                        title="Send to Device"
                                    >
                                        {checkingLoadedPlan ? (
                                            <svg className="animate-spin" viewBox="0 0 24 24" fill="none">
                                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                            </svg>
                                        ) : (
                                            <Smartphone />
                                        )}
                                        <span>{checkingLoadedPlan ? 'Checking...' : 'Send to Device'}</span>
                                    </button>
                                ) : null}
                            </BuilderToolbarGroup>

                            <BuilderToolbarGroup label="Settings">
                                <button
                                    type="button"
                                    onClick={() => onFocusModeChange(!focusMode)}
                                    aria-pressed={focusMode}
                                    aria-label={focusMode ? 'Exit Focus' : 'Focus Mode'}
                                    className={`builder-plan-action builder-plan-action-secondary ${focusMode ? 'builder-plan-action-completed-active' : ''}`}
                                    title={focusMode ? 'Exit focus mode' : 'Enter focus mode'}
                                >
                                    {focusMode ? <PanelLeftOpen /> : <PanelLeftClose />}
                                    <span>{focusMode ? 'Exit Focus' : 'Focus Mode'}</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSettingsModalOpen(true)}
                                    aria-label="Settings"
                                    className="builder-plan-action builder-plan-action-secondary"
                                    title="Builder settings"
                                >
                                    <Settings />
                                    <span>Settings</span>
                                </button>
                            </BuilderToolbarGroup>

                            {authLoading && showAuthAction ? (
                                <BuilderToolbarGroup label="Account">
                                    <div className="builder-plan-action builder-plan-action-status">
                                        <svg className="animate-spin" viewBox="0 0 24 24" fill="none">
                                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                        </svg>
                                    </div>
                                </BuilderToolbarGroup>
                            ) : !authLoading && showAuthAction && user ? (
                                <BuilderToolbarGroup label="Account">
                                    <SignOutButton
                                        redirectPath="/builder"
                                        dialogTitle="Sign out of Saker Builder?"
                                        dialogDescription="You will return to the signed-out builder page and need to sign in again before loading or sending plans."
                                        onAfterSignOut={handleBeforeSignOut}
                                        onSignOut={signOut}
                                        onError={(message) => addToast('error', message)}
                                        className="builder-plan-action"
                                        title={user.email || 'Sign Out'}
                                    >
                                        <LogOut />
                                        <span>{user.email}</span>
                                    </SignOutButton>
                                </BuilderToolbarGroup>
                            ) : !authLoading && showAuthAction ? (
                                <BuilderToolbarGroup label="Account">
                                    <button
                                        type="button"
                                        onClick={() => setAuthModalOpen(true)}
                                        disabled={!isConfigured}
                                        aria-label="Sign In"
                                        className="builder-plan-action"
                                        title="Sign In"
                                    >
                                        <LogIn />
                                        <span>Sign In</span>
                                    </button>
                                </BuilderToolbarGroup>
                            ) : null}
                        </div>
                    </div>

                    {authError && (
                        <div className="rounded-lg border border-amber-400/20 bg-amber-500/10 px-4 py-2.5 text-xs font-builder text-amber-200">
                            {authError}
                        </div>
                    )}

                    {/* ── Secondary Strip: Plan Name + Description ─────────── */}
                    <div className="grid grid-cols-2 gap-2 rounded-lg border border-white/10 bg-white/[0.02] p-2 sm:gap-3 sm:p-2.5 md:grid-cols-[minmax(160px,320px)_minmax(200px,520px)]">
                        <label className="min-w-0">
                            <span className="mb-1 block text-[11px] font-builder text-builder-muted sm:mb-1.5">Plan name</span>
                            <input
                                type="text"
                                placeholder="Plan Name"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                className="saker-product-field min-w-0 w-full px-3 py-2 text-sm font-builder transition-all placeholder-builder-muted sm:px-4 sm:py-2.5"
                            />
                        </label>
                        <label className="min-w-0">
                            <span className="mb-1 block text-[11px] font-builder text-builder-muted sm:mb-1.5">Plan summary</span>
                            <input
                                type="text"
                                placeholder="One-line description"
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                className="saker-product-field min-w-0 w-full px-3 py-2 text-sm font-builder transition-all placeholder-builder-muted sm:px-4 sm:py-2.5"
                            />
                        </label>
                    </div>
                </div>
            </header>

            {/* Toasts */}
            <ToastStack toasts={toasts} onDismiss={dismissToast} />

            <ConfirmDialog
                open={confirmLoadPlanOpen}
                title="Replace your unsaved changes?"
                description="Loading your current Saker plan replaces everything in the Builder, including edits you haven't sent. This can't be undone."
                confirmLabel="Load plan"
                cancelLabel="Keep editing"
                onConfirm={() => {
                    setConfirmLoadPlanOpen(false);
                    void loadPlanNow();
                }}
                onClose={() => setConfirmLoadPlanOpen(false)}
            />

            {/* Auth Modal */}
            <AuthModal open={authModalOpen} onClose={() => setAuthModalOpen(false)} />
            <GuestSendModal
                open={guestSendModalOpen}
                onClose={() => setGuestSendModalOpen(false)}
                signInAvailable={isConfigured}
                onSignIn={() => { setGuestSendModalOpen(false); setAuthModalOpen(true); }}
            />

            {/* Import Modal */}
            <ImportModal
                open={importModalOpen}
                onClose={() => setImportModalOpen(false)}
                onImport={(jsonStr) => handleImportJson(jsonStr)}
                addToast={addToast}
            />

            <BuilderSettingsModal
                open={settingsModalOpen}
                onClose={() => setSettingsModalOpen(false)}
                userId={user?.id ?? null}
            />

            {/* Send to Device Modal */}
            <SendToDeviceModal
                open={sendModalOpen}
                onClose={() => setSendModalOpen(false)}
                onSend={(startDate) => void handleSendToDevice({ publishMode: 'create_new', startDate })}
                sending={sending}
                calorieTargets={calorieTargets}
            />

            <LoadedPlanSendChoiceModal
                open={loadedPlanChoiceModalOpen}
                onClose={() => setLoadedPlanChoiceModalOpen(false)}
                onUpdateCurrent={() => void handleSendToDevice({ publishMode: 'update_current' })}
                onSendAsNew={handleSendAsNewPlan}
                sending={sending}
                calorieTargets={calorieTargets}
            />

            <CompileReviewModal
                open={reviewModalOpen}
                userId={user?.id ?? null}
                issues={reviewIssues}
                onClose={() => setReviewModalOpen(false)}
                onRecompile={handleRecompileReview}
            />
        </>
    );
};

export default BuilderHeader;
