"use client";

import React, { useState, useRef, useCallback, useEffect } from 'react';
import Link from 'next/link';
import { Upload, AlertCircle, X, LogIn, LogOut, ArrowLeft, Loader2, FileText, CheckCircle, Dumbbell, UtensilsCrossed, Activity, SkipForward, ChevronRight } from 'lucide-react';
import { parseMigrationFile } from '../lib/imports/parse-migration-file';
import { MAX_IMPORT_FILE_BYTES, MAX_IMPORT_BATCH_BYTES, MAX_IMPORT_FILES } from '../lib/imports/workbook-limits';
import { useAuth } from '../builder/useAuth';
import { supabase } from '../builder/supabaseClient';
import { type ParseResult, type CsvSource, type WorkoutExerciseRow } from './csvParsers';
import { useDialogFocus } from '../components/ui/use-dialog-focus';
import { readAllRows } from '../lib/data/pagination';
import { macroFactorImportRows } from '../lib/imports/macrofactor-payload';
import { withWorkoutWeightUnit } from '../lib/imports/fitnotes';
import { saveNutritionHistory, saveWeightHistory, type SaveOutcome } from '../lib/imports/save-history';
import { HEVY_EXERCISE_META } from '../builder/hevyExerciseMap';
import ResponsiveImage from '@/components/ResponsiveImage';
import SignedOutFlash from '@/components/auth/SignedOutFlash';
import SignOutButton from '@/components/auth/SignOutButton';
import TurnstileWidget from '@/components/auth/TurnstileWidget';
import ToastStack, { type ToastMessage } from '@/components/ui/ToastStack';
import {
    buildHevyImportExercisePayload,
    buildHevyImportSetPayload,
    buildHevyImportWorkoutPayload,
    createHevyCatalogModel,
    verifyHevyCatalogCompatibility,
} from '../lib/hevy/runtime';
import type { HevyImportWorkoutResult } from '../lib/hevy/types';

let _toastId = 0;

/* ─── Source Badge ────────────────────────────────────────────── */

const SOURCE_LABELS: Record<CsvSource, { label: string; color: string }> = {
    hevy: { label: 'Hevy', color: 'bg-orange-500/20 text-orange-300 border-orange-500/30' },
    strong: { label: 'Strong', color: 'bg-purple-500/20 text-purple-300 border-purple-500/30' },
    fitnotes: { label: 'FitNotes', color: 'bg-sky-500/20 text-sky-300 border-sky-500/30' },
    macrofactor: { label: 'MacroFactor', color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' },
    cronometer: { label: 'Cronometer', color: 'bg-amber-500/20 text-amber-300 border-amber-500/30' },
    myfitnesspal: { label: 'MyFitnessPal', color: 'bg-blue-500/20 text-blue-300 border-blue-500/30' },
    unknown: { label: 'Unknown', color: 'bg-red-500/20 text-red-300 border-red-500/30' },
};

/* ─── Auth Modal (reused pattern from BuilderHeader) ──────────── */

const AuthModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
    const { signInWithEmail } = useAuth();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [captchaToken, setCaptchaToken] = useState<string | null>(null);
    const [captchaAttempt, setCaptchaAttempt] = useState(0);
    const panel = useRef<HTMLDivElement>(null);
    useDialogFocus(open, panel, onClose, loading);
    useEffect(() => {
        if (!open) { setEmail(''); setPassword(''); setError(''); }
    }, [open]);

    if (!open) return null;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError('');
        const result = await signInWithEmail(email, password, captchaToken ?? undefined);
        // Tokens are single-use; every attempt needs a fresh check.
        setCaptchaAttempt((attempt) => attempt + 1);
        setLoading(false);
        if (result.error) setError(result.error);
        else onClose();
    };

    return (
        <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => { if (!loading) onClose(); }}>
            <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="migration-login-title" aria-busy={loading} tabIndex={-1} className="w-full max-w-sm rounded-2xl border border-builder-border bg-builder-bg p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center justify-between mb-6">
                    <h3 id="migration-login-title" className="text-lg font-builder font-semibold text-builder-text">Sign In to Saker</h3>
                    <button onClick={onClose} disabled={loading} aria-label="Close sign in" className="text-builder-muted hover:text-builder-text transition-colors"><X className="w-5 h-5" /></button>
                </div>
                <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                    <input type="email" aria-label="Email" autoComplete="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required
                        className="w-full bg-builder-surface border border-builder-border rounded-xl px-4 py-2.5 text-sm text-builder-text placeholder-builder-muted font-builder outline-none focus:border-builder-accent focus:ring-1 focus:ring-builder-accent/30 transition-all" />
                    <input type="password" aria-label="Password" autoComplete="current-password" maxLength={256} placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required
                        className="w-full bg-builder-surface border border-builder-border rounded-xl px-4 py-2.5 text-sm text-builder-text placeholder-builder-muted font-builder outline-none focus:border-builder-accent focus:ring-1 focus:ring-builder-accent/30 transition-all" />
                    <TurnstileWidget onToken={setCaptchaToken} resetKey={captchaAttempt} />
                    {error && (
                        <div className="flex items-center gap-2 text-xs text-red-400 font-builder">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" /><span>{error}</span>
                        </div>
                    )}
                    <button type="submit" disabled={loading}
                        className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-builder-accent hover:bg-builder-accent-hover text-white text-sm font-builder font-semibold transition-all duration-200 disabled:opacity-60 disabled:cursor-not-allowed">
                        {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
                        <span>{loading ? 'Signing in…' : 'Sign In'}</span>
                    </button>
                </form>
                <p className="mt-4 text-xs text-builder-muted text-center font-builder">Use the same account as your Saker mobile app.</p>
            </div>
        </div>
    );
};

/* ─── Migrate Page ────────────────────────────────────────────── */

interface FileEntry {
    id: string;
    file: File;
    result: ParseResult | null;
    status: 'pending' | 'parsing' | 'parsed' | 'importing' | 'done' | 'error';
    errorMsg?: string;
    /** Chosen by the person when the file does not say. */
    weightUnit?: 'kg' | 'lb';
}

/** The file with the person's unit applied to weights that had none. */
function withWeightUnit(result: ParseResult, unit: 'kg' | 'lb' | undefined): ParseResult {
    if (!result.needsWeightUnit || !unit) return result;
    return {
        ...result,
        workouts: result.workouts && withWorkoutWeightUnit(result.workouts, unit),
        weights: result.weights?.map((row) => ({ ...row, unit })),
    };
}

interface ImportProgress {
    current: number;
    total: number;
    skipped: number;
    errors: number;
    startedAt: number;
}

interface HevyImportSummary {
    workoutsInserted: number;
    workoutsSkipped: number;
    resolvedCount: number;
    ambiguousCount: number;
    gapCount: number;
    customsCreatedOrReused: number;
}

function formatETA(ms: number): string {
    if (!isFinite(ms) || ms <= 0) return '';
    const totalSec = Math.ceil(ms / 1000);
    if (totalSec < 60) return `~${totalSec}s remaining`;
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `~${min}m ${sec}s remaining`;
}

function getHevyLoggedAt(startTime: string | null, workoutDate: string): string {
    if (startTime) return startTime;
    if (workoutDate) return new Date(`${workoutDate}T00:00:00.000Z`).toISOString();
    return new Date().toISOString();
}

const MigratePage: React.FC = () => {
    const { user, loading: authLoading, signOut, authError, isConfigured } = useAuth();
    const [authModalOpen, setAuthModalOpen] = useState(false);
    const [toasts, setToasts] = useState<ToastMessage[]>([]);
    const [files, setFiles] = useState<FileEntry[]>([]);
    const [dragOver, setDragOver] = useState(false);
    const [importing, setImporting] = useState(false);
    const [importDone, setImportDone] = useState(false);
    const [progress, setProgress] = useState<ImportProgress | null>(null);
    const [hevySummary, setHevySummary] = useState<HevyImportSummary | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const currentOwner = useRef(user?.id ?? null);
    currentOwner.current = user?.id ?? null;
    const previousOwner = useRef(user?.id ?? null);
    const importGeneration = useRef(0);

    const addToast = useCallback((tone: 'success' | 'error', message: string) => {
        const id = ++_toastId;
        setToasts((prev) => [...prev, { id, tone, message }]);
        setTimeout(() => setToasts((prev) => prev.filter((toast) => toast.id !== id)), 5000);
    }, []);

    const dismissToast = useCallback((id: number) => {
        setToasts((prev) => prev.filter((toast) => toast.id !== id));
    }, []);

    const handleBeforeSignOut = useCallback(() => {
        importGeneration.current++;
        for (const controller of parsing.current.values()) controller.abort();
        parsing.current.clear();
        setAuthModalOpen(false);
        setFiles([]);
        setDragOver(false);
        setImporting(false);
        setImportDone(false);
        setProgress(null);
        setHevySummary(null);
    }, []);

    // ── File handling ──────────────────────────────────────────────

    const parsing = useRef(new Map<string, AbortController>());
    useEffect(() => {
        const owner = user?.id ?? null;
        if (previousOwner.current && previousOwner.current !== owner) handleBeforeSignOut();
        previousOwner.current = owner;
    }, [user?.id, handleBeforeSignOut]);
    useEffect(() => () => {
        for (const controller of parsing.current.values()) controller.abort();
        parsing.current.clear();
    }, []);
    const cancelParsing = () => {
        for (const controller of parsing.current.values()) controller.abort();
        parsing.current.clear();
    };

    const processFiles = useCallback((fileList: FileList | File[]) => {
        const selected = Array.from(fileList).filter((file) => /\.(csv|xlsx|zip)$/i.test(file.name));
        if (!selected.length) {
            addToast('error', 'Choose a CSV, XLSX or ZIP export.');
            return;
        }
        if (selected.length + files.length > MAX_IMPORT_FILES ||
            selected.reduce((total, file) => total + file.size, 0) + files.reduce((total, entry) => total + entry.file.size, 0) > MAX_IMPORT_BATCH_BYTES) {
            addToast('error', 'Select at most 20 files and 100 MB in total. Import larger histories in batches.');
            return;
        }
        const entries: FileEntry[] = selected.map((file) => ({
            id: crypto.randomUUID(), file, result: null,
            status: file.size > MAX_IMPORT_FILE_BYTES ? 'error' : 'parsing',
            errorMsg: file.size > MAX_IMPORT_FILE_BYTES ? 'File exceeds the 50 MB limit. Split the export into smaller files.' : undefined,
        }));
        setFiles((previous) => [...previous, ...entries]);
        setImportDone(false);
        setHevySummary(null);
        for (const entry of entries) {
            if (entry.status === 'error') continue;
            const controller = new AbortController();
            parsing.current.set(entry.id, controller);
            void parseMigrationFile(entry.file, controller.signal).then((result) => {
                if (controller.signal.aborted) return;
                setFiles((previous) => previous.map((item) => item.id === entry.id
                    ? { ...item, result, status: result.error ? 'error' : 'parsed', errorMsg: result.error }
                    : item));
            }).catch((error) => {
                if (controller.signal.aborted) return;
                setFiles((previous) => previous.map((item) => item.id === entry.id
                    ? { ...item, status: 'error', errorMsg: error instanceof Error ? error.message : 'File parsing failed.' }
                    : item));
            }).finally(() => parsing.current.delete(entry.id));
        }
    }, [files, addToast]);

    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        setDragOver(false);
        if (!isConfigured || importing) {
            return;
        }
        processFiles(e.dataTransfer.files);
    }, [isConfigured, importing, processFiles]);

    const handleDragOver = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        setDragOver(true);
    }, []);

    const handleDragLeave = useCallback(() => setDragOver(false), []);

    const handleBrowse = () => fileInputRef.current?.click();
    const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (!isConfigured) {
            e.target.value = '';
            return;
        }

        if (e.target.files) processFiles(e.target.files);
        e.target.value = '';
    };

    const removeFile = (id: string) => {
        parsing.current.get(id)?.abort();
        parsing.current.delete(id);
        setFiles((prev) => prev.filter((entry) => entry.id !== id));
    };

    // ── Import to Supabase ─────────────────────────────────────────

    const updateFileStatus = useCallback((id: string, status: FileEntry['status'], errorMsg?: string) => {
        setFiles(prev => prev.map(entry => entry.id === id ? { ...entry, status, errorMsg } : entry));
    }, []);

    const handleImport = async () => {
        if (!isConfigured) {
            setAuthModalOpen(true);
            return;
        }

        if (!user) {
            setAuthModalOpen(true);
            return;
        }

        // Build a list of (fileIndex, result) pairs so we can map back to the correct file entry
        const parsedEntries: { fileId: string; result: ParseResult }[] = [];
        files.forEach((f) => {
            if (f.status === 'parsed' && f.result) parsedEntries.push({ fileId: f.id, result: withWeightUnit(f.result, f.weightUnit) });
        });
        if (parsedEntries.length === 0 || unitMissing) return;
        const owner = user.id;
        const generation = ++importGeneration.current;
        const isCurrent = () => currentOwner.current === owner && importGeneration.current === generation;
        const requireCurrent = () => { if (!isCurrent()) throw new Error('Import stopped because the signed-in account changed.'); };

        setImporting(true);
        setHevySummary(null);

        // Count total workouts across all files for progress tracking
        let totalWorkouts = 0;
        for (const { result } of parsedEntries) {
            if (result.workouts) totalWorkouts += result.workouts.workouts.length;
            if (result.foodLogs) totalWorkouts += result.foodLogs.length;
            totalWorkouts += (result.nutrition?.length ?? 0) + (result.weights?.length ?? 0);
        }

        const prog: ImportProgress = { current: 0, total: totalWorkouts, skipped: 0, errors: 0, startedAt: Date.now() };
        setProgress({ ...prog });

        let anySuccess = false;
        const hevySummaryAcc: HevyImportSummary = {
            workoutsInserted: 0,
            workoutsSkipped: 0,
            resolvedCount: 0,
            ambiguousCount: 0,
            gapCount: 0,
            customsCreatedOrReused: 0,
        };

        try {
            const needsHevyCatalog = parsedEntries.some(({ result }) => result.workouts);
            let hevyCatalogModel: Awaited<ReturnType<typeof createHevyCatalogModel>> | null = null;
            if (needsHevyCatalog) {
                const hevyCatalogRows = await readAllRows(() => supabase
                    .from('exercises')
                    .select('id, canonical_name, variation, equipment, search_aliases, movement_pattern')
                    .order('id', { ascending: true }));
                requireCurrent();
                hevyCatalogModel = await createHevyCatalogModel(hevyCatalogRows);
                requireCurrent();
                if (!verifyHevyCatalogCompatibility(hevyCatalogModel).ok) {
                    throw new Error('Saker could not load its exercise list, so nothing was imported. Please try again.');
                }
            }

            for (const { fileId, result } of parsedEntries) {
                requireCurrent();
                if (result.error) continue;

                updateFileStatus(fileId, 'importing');

                if (result.source === 'macrofactor' && result.foodLogs) {
                    let errorCount = 0;
                    const rows = macroFactorImportRows(result.foodLogs);
                    for (let offset = 0; offset < rows.length;) {
                        const chunk: ReturnType<typeof macroFactorImportRows> = [];
                        while (offset < rows.length && chunk.length < 500) {
                            const candidate = rows[offset]!;
                            if (chunk.length && new TextEncoder().encode(JSON.stringify([...chunk, candidate])).length > 450 * 1024) break;
                            chunk.push(candidate); offset++;
                        }
                        requireCurrent();
                        const { data, error } = await supabase.rpc('import_macrofactor_logs', {
                            p_expected_user_id: owner, p_rows: chunk,
                        });
                        requireCurrent();
                        if (error || !data || !Number.isSafeInteger(data.inserted) || !Number.isSafeInteger(data.duplicates) || data.inserted < 0 || data.duplicates < 0 ||
                            data.inserted + data.duplicates !== chunk.length) {
                            errorCount++; prog.errors += chunk.length;
                        } else {
                            prog.skipped += data.duplicates;
                            anySuccess ||= data.inserted > 0;
                        }
                        prog.current += chunk.length;
                        setProgress({ ...prog });
                    }
                    if (errorCount > 0) {
                        updateFileStatus(fileId, 'error', 'Imported with ' + errorCount + ' errors. Retry this file safely to complete missing rows.');
                    } else {
                        updateFileStatus(fileId, 'done');
                        anySuccess = true;
                    }

                } else if (result.source === 'cronometer' || result.source === 'myfitnesspal') {
                    let failed = 0;
                    const options = {
                        client: supabase, owner, source: result.source, requireCurrent,
                        onBatch: (outcome: SaveOutcome) => {
                            failed += outcome.failed;
                            prog.errors += outcome.failed;
                            prog.skipped += outcome.skipped;
                            prog.current += outcome.added + outcome.skipped + outcome.failed;
                            anySuccess ||= outcome.added > 0;
                            setProgress({ ...prog });
                        },
                    };
                    // Weigh-ins first: they can be saved even where food can't be yet.
                    await saveWeightHistory(result.weights ?? [], options);
                    await saveNutritionHistory(result.nutrition ?? [], options);
                    if (failed > 0) {
                        updateFileStatus(fileId, 'error', `${failed.toLocaleString()} rows could not be saved. Retry this file safely to complete missing rows.`);
                    } else {
                        updateFileStatus(fileId, 'done');
                    }

                } else if (result.workouts) {
                    if (!hevyCatalogModel) {
                        throw new Error('Hevy catalog model was not initialized.');
                    }

                    let errorCount = 0;

                    const workoutsInOrder = [...result.workouts.workouts].sort((a, b) => {
                        const da = a.start_time || a.workout_date || '';
                        const db = b.start_time || b.workout_date || '';
                        return da < db ? -1 : da > db ? 1 : 0;
                    });

                    for (const w of workoutsInOrder) {
                        requireCurrent();
                        const setsForWorkout = result.workouts.exercises.filter(
                            (ex) => ex._workout_key === w._workout_key,
                        );

                        const exerciseGroups = new Map<string, WorkoutExerciseRow[]>();
                        for (const setRow of setsForWorkout) {
                            const groupKey = `${setRow.exercise_order}::${setRow.exercise_name}`;
                            if (!exerciseGroups.has(groupKey)) {
                                exerciseGroups.set(groupKey, []);
                            }
                            exerciseGroups.get(groupKey)!.push(setRow);
                        }

                        let exerciseIter = 0;
                        const exercisePayloads = Array.from(exerciseGroups.values())
                            .sort((left, right) => {
                                const leftOrder = left[0]?.exercise_order ?? 0;
                                const rightOrder = right[0]?.exercise_order ?? 0;
                                if (leftOrder !== rightOrder) return leftOrder - rightOrder;
                                return (left[0]?.exercise_name ?? '').localeCompare(right[0]?.exercise_name ?? '');
                            })
                            .map((sets) => {
                                const orderedSets = [...sets].sort((left, right) => (left.set_order ?? 0) - (right.set_order ?? 0));
                                const sample = orderedSets[0];

                                return buildHevyImportExercisePayload({
                                    title: sample.exercise_name,
                                    orderIndex: exerciseIter++,
                                    notes: sample.exercise_notes,
                                    meta: HEVY_EXERCISE_META[sample.exercise_name],
                                    model: hevyCatalogModel,
                                    sets: orderedSets.map((setRow, setIndex) =>
                                        buildHevyImportSetPayload({
                                            setNumber: setIndex + 1,
                                            reps: setRow.reps,
                                            weightKg: setRow.weight_kg,
                                            enteredWeight: setRow.entered_weight,
                                            enteredUnit: setRow.entered_unit,
                                            durationSeconds: setRow.duration_seconds,
                                            distanceValue: setRow.distance_value,
                                            distanceUnit: setRow.distance_unit,
                                            rpe: setRow.rpe,
                                            notes: setRow.notes,
                                            setType: setRow.set_type,
                                        }),
                                    ),
                                });
                            });

                        const workoutPayload = buildHevyImportWorkoutPayload({
                            name: w.workout_name,
                            workoutDate: w.workout_date || null,
                            loggedAt: getHevyLoggedAt(w.start_time, w.workout_date),
                            durationSeconds: w.duration_min * 60,
                            notes: w.notes,
                            exercises: exercisePayloads,
                        });

                        const { data: rpcData, error: rpcError } = await supabase.rpc('import_history_workout', {
                            p_expected_user_id: owner,
                            payload: workoutPayload,
                        });
                        requireCurrent();

                        if (rpcError || !rpcData || typeof rpcData !== 'object' || !['inserted', 'skipped_conflict'].includes(rpcData.status)) {
                            console.error('[migration] workout import failed');
                            errorCount++;
                            prog.current++;
                            prog.errors++;
                            setProgress({ ...prog });
                            continue;
                        }

                        const rpcResult = rpcData as HevyImportWorkoutResult;
                        if (rpcResult.status === 'inserted') {
                            anySuccess = true;
                            hevySummaryAcc.workoutsInserted += 1;
                        } else if (rpcResult.status === 'skipped_conflict') {
                            hevySummaryAcc.workoutsSkipped += 1;
                            prog.skipped++;
                        }

                        hevySummaryAcc.resolvedCount += rpcResult.resolved_count ?? 0;
                        hevySummaryAcc.ambiguousCount += rpcResult.ambiguous_count ?? 0;
                        hevySummaryAcc.gapCount += rpcResult.gap_count ?? 0;
                        hevySummaryAcc.customsCreatedOrReused += rpcResult.customs_created_or_reused ?? 0;

                        prog.current++;
                        setProgress({ ...prog });
                    }

                    if (errorCount > 0) {
                        updateFileStatus(fileId, 'error', 'Completed with ' + errorCount + ' workout import errors. Retry this file safely to complete missing workouts.');
                    } else {
                        updateFileStatus(fileId, 'done');
                        anySuccess = true;
                    }

                }
            }

            if (
                hevySummaryAcc.workoutsInserted > 0 ||
                hevySummaryAcc.workoutsSkipped > 0 ||
                hevySummaryAcc.resolvedCount > 0 ||
                hevySummaryAcc.ambiguousCount > 0 ||
                hevySummaryAcc.customsCreatedOrReused > 0
            ) {
                setHevySummary(hevySummaryAcc);
            }

            requireCurrent();
            setImportDone(prog.errors === 0 && (anySuccess || prog.skipped === prog.total));
        } catch (err: any) {
            if (!isCurrent()) return;
            setFiles((prev) =>
                prev.map((f) =>
                    f.status === 'importing'
                        ? { ...f, status: 'error', errorMsg: err.message || 'Import failed' }
                        : f
                )
            );
        } finally {
            if (isCurrent()) setImporting(false);
        }
    };

    // ── Derived state ──────────────────────────────────────────────

    const parsedCount = files.filter((f) => f.status === 'parsed').length;
    const unitMissing = files.some((f) => f.status === 'parsed' && f.result?.needsWeightUnit && !f.weightUnit);
    const totalRows = files.reduce((sum, f) => sum + (f.result?.rowCount ?? 0), 0);
    const ownerChanged = !!previousOwner.current && previousOwner.current !== currentOwner.current;

    return (
        <div className="min-h-screen bg-builder-bg font-builder text-builder-text">
            <SignedOutFlash message="You signed out of the migration flow." />
            <ToastStack toasts={toasts} onDismiss={dismissToast} />

            {/* ── Navbar ─────────────────────────────────────────────── */}
            <header className="sticky top-0 z-50 flex items-center justify-between px-6 py-3 border-b border-builder-border bg-builder-bg/80 backdrop-blur-xl">
                <div className="flex items-center gap-4">
                    <Link href="/" className="flex items-center gap-3 select-none group">
                        <ResponsiveImage src="/media/web_icon_nobg.png" width={48} height={48} alt="Saker Logo" className="w-12 h-12 object-contain" />
                        <span className="text-builder-text font-builder font-semibold text-lg tracking-tight">Saker</span>
                    </Link>
                    <Link href="/" className="hidden sm:flex items-center gap-1.5 text-sm text-builder-muted hover:text-builder-text transition-colors">
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Back to Saker</span>
                    </Link>
                </div>

                <div className="flex items-center gap-3">
                    <Link href="/builder" className="text-sm text-builder-muted hover:text-builder-text transition-colors">
                        Saker Builder
                    </Link>
                    <div className="w-px h-5 bg-builder-border" />
                    {authLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin text-builder-muted" />
                    ) : user ? (
                        <SignOutButton
                            redirectPath="/migrate"
                            dialogTitle="Sign out of Saker?"
                            dialogDescription="This will clear your current import session and return you to the signed-out migration page."
                            onAfterSignOut={handleBeforeSignOut}
                            onSignOut={signOut}
                            onError={(message) => addToast('error', message)}
                            className="flex items-center gap-2 px-3 py-2 rounded-xl border border-builder-border bg-builder-surface hover:bg-builder-surface-hover text-builder-text-secondary hover:text-builder-text text-sm font-medium transition-all"
                            title={user.email || 'Sign Out'}
                        >
                            <LogOut className="w-4 h-4" />
                            <span className="hidden sm:inline max-w-[140px] truncate">{user.email}</span>
                        </SignOutButton>
                    ) : (
                        <button onClick={() => setAuthModalOpen(true)}
                            disabled={!isConfigured}
                            className="flex items-center gap-2 px-3 py-2 rounded-xl border border-builder-border bg-builder-surface hover:bg-builder-surface-hover text-builder-text-secondary hover:text-builder-text text-sm font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed">
                            <LogIn className="w-4 h-4" />
                            <span>Sign In</span>
                        </button>
                    )}
                </div>
            </header>

            {authError && (
                <div className="mx-auto max-w-3xl px-4 sm:px-6 pt-4">
                    <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
                        {authError}
                    </div>
                </div>
            )}

            {/* ── Main Content ───────────────────────────────────────── */}
            <main className="mx-auto max-w-3xl px-4 sm:px-6 py-12 sm:py-20">
                {/* Title */}
                <div className="text-center mb-10">
                    <h1 className="text-3xl sm:text-4xl font-bold tracking-tight bg-gradient-to-r from-white via-blue-200 to-builder-accent bg-clip-text text-transparent mb-3">
                        Migrate to Saker
                    </h1>
                    <p className="text-builder-muted text-sm sm:text-base max-w-lg mx-auto">
                        Bring your training history from Hevy, Strong or FitNotes, and your food log from MacroFactor,
                        Cronometer or MyFitnessPal. Drop the CSV, XLSX or ZIP export below.
                    </p>
                </div>

                {/* ── Drop Zone ──────────────────────────────────────── */}
                <div
                    role="button"
                    tabIndex={isConfigured ? 0 : -1}
                    aria-label="Choose CSV, XLSX or ZIP files to import"
                    aria-disabled={!isConfigured || importing}
                    onKeyDown={(event) => { if (isConfigured && !importing && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); handleBrowse(); } }}
                    onDrop={handleDrop}
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onClick={() => {
                        if (isConfigured && !importing) {
                            handleBrowse();
                        }
                    }}
                    className={`relative cursor-pointer rounded-2xl border-2 border-dashed transition-all duration-300 p-12 sm:p-16 text-center group
                        ${
    dragOver
        ? 'border-builder-accent bg-builder-accent/5 shadow-[0_0_40px_rgba(59,130,246,0.15)] scale-[1.01]'
        : 'border-builder-border hover:border-builder-accent/50 hover:bg-builder-surface/50'
}`}
                >
                    <div className={`mx-auto mb-6 w-16 h-16 rounded-2xl flex items-center justify-center transition-all duration-300
                        ${dragOver ? 'bg-builder-accent/20 scale-110' : 'bg-builder-surface group-hover:bg-builder-accent/10'}`}>
                        <Upload className={`w-8 h-8 transition-colors duration-300 ${dragOver ? 'text-builder-accent' : 'text-builder-muted group-hover:text-builder-accent'}`} />
                    </div>
                    <p className="text-lg sm:text-xl font-semibold text-builder-text mb-2">
                        Drop your export here
                    </p>
                    <p className="text-sm text-builder-muted mb-6">
                        {isConfigured ? 'or click to browse your files' : 'Supabase auth must be configured before imports can run'}
                    </p>
                    <div className="flex items-center justify-center gap-3 flex-wrap">
                        <span className={`px-3 py-1 rounded-full text-xs font-medium border ${SOURCE_LABELS.hevy.color}`}>
                            {SOURCE_LABELS.hevy.label}
                        </span>
                        {(['strong', 'fitnotes', 'macrofactor', 'cronometer', 'myfitnesspal'] as CsvSource[]).map((s) => (
                            <span key={s} className={`px-3 py-1 rounded-full text-xs font-medium border ${SOURCE_LABELS[s].color}`}>
                                {SOURCE_LABELS[s].label}
                            </span>
                        ))}
                    </div>
                    <input ref={fileInputRef} type="file" accept=".csv,.xlsx,.zip" multiple onChange={handleFileInput} className="hidden" disabled={!isConfigured || importing} />
                </div>

                {/* ── File List ──────────────────────────────────────── */}
                {!ownerChanged && files.length > 0 && (
                    <div className="mt-8 space-y-3">
                        <div className="flex items-center justify-between mb-2">
                            <h3 className="text-sm font-semibold text-builder-text">{files.length} file{files.length !== 1 ? 's' : ''} · {totalRows.toLocaleString()} rows</h3>
                            <button disabled={importing} onClick={() => { cancelParsing(); setFiles([]); setImportDone(false); setHevySummary(null); }} className="text-xs text-builder-muted hover:text-red-400 transition-colors disabled:opacity-50">
                                Clear all
                            </button>
                        </div>

                        {files.map((entry) => {
                            const badge = entry.result ? SOURCE_LABELS[entry.result.source] : null;
                            const warnings = entry.result?.warnings ?? [];
                            return (
                                <div key={entry.id} className="flex items-center gap-3 px-4 py-3 rounded-xl border border-builder-border bg-builder-surface/50">
                                    <FileText className="w-5 h-5 text-builder-muted shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <p className="text-sm font-medium text-builder-text truncate">{entry.file.name}</p>
                                        <p className="text-xs text-builder-muted">
                                            {entry.status === 'parsing' && 'Detecting format…'}
                                            {entry.status === 'parsed' && entry.result && `${ entry.result.rowCount.toLocaleString() } rows detected`}
                                            {entry.status === 'importing' && 'Importing…'}
                                            {entry.status === 'done' && 'Imported successfully'}
                                            {entry.status === 'error' && (entry.errorMsg || 'Error')}
                                        </p>
                                        {warnings.length > 0 && entry.status !== 'error' && (
                                            <div className="mt-1 space-y-1">
                                                {warnings.slice(0, 2).map((warning, warningIndex) => (
                                                    <p key={warningIndex} className="text-xs text-amber-300/90">
                                                        {warning}
                                                    </p>
                                                ))}
                                                {warnings.length > 2 && (
                                                    <p className="text-xs text-builder-muted">
                                                        +{warnings.length - 2} more warning{warnings.length - 2 === 1 ? '' : 's'}
                                                    </p>
                                                )}
                                            </div>
                                        )}
                                        {entry.status === 'parsed' && entry.result?.needsWeightUnit && (
                                            <fieldset disabled={importing} className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-builder-text">
                                                <legend className="float-left mr-4">This file doesn&apos;t say which unit its weights are in:</legend>
                                                {(['lb', 'kg'] as const).map((unit) => (
                                                    <label key={unit} className="flex items-center gap-1.5 py-1">
                                                        <input
                                                            type="radio"
                                                            name={`weight-unit-${entry.id}`}
                                                            checked={entry.weightUnit === unit}
                                                            onChange={() => setFiles((previous) => previous.map((item) => item.id === entry.id ? { ...item, weightUnit: unit } : item))}
                                                        />
                                                        {unit === 'lb' ? 'Pounds' : 'Kilograms'}
                                                    </label>
                                                ))}
                                            </fieldset>
                                        )}
                                    </div>
                                    {badge && (
                                        <span className={`shrink-0 px-2.5 py-0.5 rounded-full text-xs font-medium border ${badge.color}`}>
                                            {badge.label}
                                        </span>
                                    )}
                                    {entry.status === 'done' && <CheckCircle className="w-4 h-4 text-green-400 shrink-0" />}
                                    {entry.status === 'error' && <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />}
                                    {entry.status === 'importing' && <Loader2 className="w-4 h-4 text-builder-accent animate-spin shrink-0" />}
                                    {(entry.status === 'parsed' || entry.status === 'error') && (
                                        <button disabled={importing} aria-label={`Remove ${entry.file.name}`} onClick={(e) => { e.stopPropagation(); removeFile(entry.id); }}
                                            className="shrink-0 text-builder-muted hover:text-red-400 transition-colors">
                                            <X className="w-4 h-4" />
                                        </button>
                                    )}
                                </div>
                            );
                        })}

                        {/* Import button / Progress bar */}
                        {!importDone && (parsedCount > 0 || importing) && (
                            <div className="mt-4">
                                {importing && progress && progress.total > 0 ? (
                                    <div className="space-y-3">
                                        {/* Progress bar */}
                                        <svg role="progressbar" aria-label="Import progress" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.current} viewBox="0 0 100 3" preserveAspectRatio="none" className="w-full h-3 rounded-full bg-builder-surface border border-builder-border overflow-hidden">
                                            <rect width={Math.min(100, (progress.current / progress.total) * 100)} height="3" className="fill-builder-accent" />
                                        </svg>
                                        {/* Progress text */}
                                        <div className="flex items-center justify-between text-xs text-builder-muted">
                                            <span className="flex items-center gap-2">
                                                <Loader2 className="w-3.5 h-3.5 animate-spin text-builder-accent" />
                                                Importing {progress.current.toLocaleString()} of {progress.total.toLocaleString()}
                                            </span>
                                            <span>
                                                {progress.current > 0 && (() => {
                                                    const elapsed = Date.now() - progress.startedAt;
                                                    const msPerItem = elapsed / progress.current;
                                                    const remainingMs = msPerItem * (progress.total - progress.current);
                                                    return formatETA(remainingMs);
                                                })()}
                                            </span>
                                        </div>
                                        {/* Skip / error counts */}
                                        {(progress.skipped > 0 || progress.errors > 0) && (
                                            <div className="flex items-center gap-4 text-xs">
                                                {progress.skipped > 0 && (
                                                    <span className="flex items-center gap-1.5 text-yellow-400">
                                                        <SkipForward className="w-3.5 h-3.5" />
                                                        {progress.skipped.toLocaleString()} already in Saker, skipped
                                                    </span>
                                                )}
                                                {progress.errors > 0 && (
                                                    <span className="flex items-center gap-1.5 text-red-400">
                                                        <AlertCircle className="w-3.5 h-3.5" />
                                                        {progress.errors} error{progress.errors !== 1 ? 's' : ''}
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <button
                                        onClick={handleImport}
                                        disabled={importing || (!!user && unitMissing)}
                                        className="w-full flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-builder-accent hover:bg-builder-accent-hover text-white text-sm font-semibold transition-all duration-200 disabled:opacity-60 disabled:cursor-not-allowed shadow-lg shadow-builder-accent/25"
                                    >
                                        {!user ? (
                                            <><LogIn className="w-4 h-4" /><span>Sign In to Import</span></>
                                        ) : unitMissing ? (
                                            <span>Choose the weight unit above to continue</span>
                                        ) : (
                                            <><Upload className="w-4 h-4" /><span>Import {parsedCount} file{parsedCount !== 1 ? 's' : ''} to Saker ({totalRows.toLocaleString()} rows)</span></>
                                        )}
                                    </button>
                                )}
                            </div>
                        )}

                        {importDone && (
                            <div className="mt-4 p-4 rounded-xl border border-green-500/30 bg-green-500/5 text-center">
                                <CheckCircle className="w-6 h-6 text-green-400 mx-auto mb-2" />
                                <p className="text-sm font-medium text-green-300">All data imported successfully!</p>
                                {progress && progress.skipped > 0 && (
                                    <p className="text-xs text-yellow-400 mt-1">
                                        {progress.skipped.toLocaleString()} {progress.skipped === 1 ? 'entry was' : 'entries were'} already in Saker and skipped.
                                    </p>
                                )}
                                {hevySummary && (
                                    <div className="mt-3 grid grid-cols-2 gap-2 text-left text-xs text-builder-muted">
                                        <p>Workouts inserted: <span className="text-builder-text">{hevySummary.workoutsInserted}</span></p>
                                        <p>Workouts skipped: <span className="text-builder-text">{hevySummary.workoutsSkipped}</span></p>
                                        <p>Resolved matches: <span className="text-builder-text">{hevySummary.resolvedCount}</span></p>
                                        <p>Ambiguous titles: <span className="text-builder-text">{hevySummary.ambiguousCount}</span></p>
                                        <p>Catalog gaps: <span className="text-builder-text">{hevySummary.gapCount}</span></p>
                                        <p>Customs created/reused: <span className="text-builder-text">{hevySummary.customsCreatedOrReused}</span></p>
                                    </div>
                                )}
                                <p className="text-xs text-builder-muted mt-1">Open the Saker app on your device to see your imported data.</p>
                            </div>
                        )}
                    </div>
                )}

                {/* ── Info Cards ─────────────────────────────────────── */}
                <div className="mt-16 grid grid-cols-2 sm:grid-cols-3 gap-4">
                    <Link href="/migrate/hevy" className="rounded-xl border border-builder-border bg-builder-surface/30 p-5 text-center hover:border-builder-accent/30 transition-colors group">
                        <div className="mx-auto mb-3 w-10 h-10 rounded-xl bg-builder-surface flex items-center justify-center"><Dumbbell className="w-6 h-6 text-orange-400" /></div>
                        <h4 className="text-sm font-semibold text-builder-text mb-1">Hevy</h4>
                        <p className="text-xs text-builder-muted mb-2">Workout history with sets, reps, and weight.</p>
                        <span className="inline-flex items-center gap-1 text-xs text-builder-accent opacity-0 group-hover:opacity-100 transition-opacity">
                            How to export <ChevronRight className="w-3 h-3" />
                        </span>
                    </Link>
                    {[
                        { title: 'Strong', href: '/migrate/strong', desc: 'Exercise logs with RPE and duration.', icon: <Dumbbell className="w-6 h-6 text-purple-400 rotate-90" /> },
                        { title: 'FitNotes', href: '/migrate/fitnotes', desc: 'Sets, reps and weights from iPhone or Android.', icon: <Dumbbell className="w-6 h-6 text-sky-400" /> },
                        { title: 'MacroFactor', href: '/migrate/macrofactor', desc: 'Nutrition logs with macros and meals.', icon: <UtensilsCrossed className="w-6 h-6 text-emerald-400" /> },
                        { title: 'Cronometer', href: '/migrate/cronometer', desc: 'Foods with vitamins and minerals, and weigh-ins.', icon: <UtensilsCrossed className="w-6 h-6 text-amber-400" /> },
                        { title: 'MyFitnessPal', href: '/migrate/myfitnesspal', desc: 'Meal totals and weigh-ins.', icon: <UtensilsCrossed className="w-6 h-6 text-blue-400" /> },
                    ].map((card) => (
                        <Link href={card.href} key={card.title} className="rounded-xl border border-builder-border bg-builder-surface/30 p-5 text-center hover:border-builder-accent/30 transition-colors group">
                            <div className="mx-auto mb-3 w-10 h-10 rounded-xl bg-builder-surface flex items-center justify-center">{card.icon}</div>
                            <h4 className="text-sm font-semibold text-builder-text mb-1">{card.title}</h4>
                            <p className="text-xs text-builder-muted mb-2">{card.desc}</p>
                            <span className="inline-flex items-center gap-1 text-xs text-builder-accent">How to export <ChevronRight className="w-3 h-3" /></span>
                        </Link>
                    ))}
                    <Link href="/imports#import-strava" className="rounded-xl border border-builder-border bg-builder-surface/30 p-5 text-center hover:border-builder-accent/30 transition-colors group">
                        <div className="mx-auto mb-3 w-10 h-10 rounded-xl bg-builder-surface flex items-center justify-center"><Activity className="w-6 h-6 text-blue-400" /></div>
                        <h4 className="text-sm font-semibold text-builder-text mb-1">Strava</h4>
                        <p className="text-xs text-builder-muted mb-2">Activity history from Strava&apos;s bulk export.</p>
                        <span className="inline-flex items-center gap-1 text-xs text-builder-accent">Import it <ChevronRight className="w-3 h-3" /></span>
                    </Link>
                </div>
            </main>

            {/* ── Auth Modal ─────────────────────────────────────────── */}
            <AuthModal open={authModalOpen} onClose={() => setAuthModalOpen(false)} />
        </div>
    );
};

export default MigratePage;
