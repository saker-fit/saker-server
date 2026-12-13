import React, { useEffect, useMemo, useState, useRef, useId } from 'react';
import { useDialogFocus } from '@/components/ui/use-dialog-focus';
import { AlertCircle, CheckCircle2, Search, X } from 'lucide-react';

import {
    formatStableExerciseProtocolLabel,
    loadApprovedExerciseCatalog,
    searchApprovedExerciseOptions,
    type ApprovedExerciseCatalog,
    type ApprovedExerciseOption,
} from '../lib/exercises/approvedCatalog';
import { buildBuilderExerciseSelection as buildSelection } from './exerciseSelections';
import { replaceStrengthProtocolLineName } from '../lib/plans/strengthProtocol';
import type { CompilePlanIssue } from '../lib/plans/builderCompile';
import { supabase } from './supabaseClient';
import { useBuilderStore } from './store';

interface CompileReviewModalProps {
    open: boolean;
    userId: string | null;
    issues: CompilePlanIssue[];
    onClose: () => void;
    onRecompile: () => Promise<void>;
}

function buildIssueKey(issue: CompilePlanIssue): string {
    return `${issue.sessionId}:${issue.lineIndex ?? -1}:${issue.kind}:${issue.setNumber ?? -1}:${issue.field ?? ''}:${issue.rawLine}:${issue.rawValue ?? ''}`;
}

function getVisibleOptionKey(option: Pick<ApprovedExerciseOption, 'displayLabel' | 'equipmentLabel'>): string {
    return `${option.displayLabel}::${option.equipmentLabel}`;
}

const CompileReviewModal: React.FC<CompileReviewModalProps> = ({
    open,
    userId,
    issues,
    onClose,
    onRecompile,
}) => {
    const sessions = useBuilderStore((state) => state.sessions);
    const updateSession = useBuilderStore((state) => state.updateSession);
    const setExerciseSelection = useBuilderStore((state) => state.setExerciseSelection);
    const selectSession = useBuilderStore((state) => state.selectSession);
    const [catalog, setCatalog] = useState<ApprovedExerciseCatalog | null>(null);
    const [options, setOptions] = useState<ApprovedExerciseOption[]>([]);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [resolvingKey, setResolvingKey] = useState('');
    const [queries, setQueries] = useState<Record<string, string>>({});

    useEffect(() => {
        if (!open || !userId) {
            setCatalog(null);
            setOptions([]);
            return;
        }

        let cancelled = false;
        setLoading(true);
        setLoadError('');

        loadApprovedExerciseCatalog(supabase as any, userId)
            .then((catalog) => {
                if (!cancelled) {
                    setCatalog(catalog);
                    setOptions(catalog.options);
                }
            })
            .catch((error: any) => {
                if (!cancelled) {
                    setCatalog(null);
                    setOptions([]);
                    setLoadError(error?.message || 'Failed to load the approved exercise catalog.');
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setLoading(false);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [open, userId]);

    useEffect(() => {
        if (!open) {
            return;
        }

        setQueries((current) => {
            const next = { ...current };
            for (const issue of issues) {
                const key = buildIssueKey(issue);
                if (!(key in next) && issue.exerciseName) {
                    next[key] = issue.exerciseName;
                }
            }
            return next;
        });
    }, [issues, open]);

    const planIssues = useMemo(
        () => issues.filter((issue) => issue.kind === 'plan_invalid'),
        [issues],
    );
    const sessionIssues = useMemo(
        () => issues.filter((issue) => issue.kind === 'session_invalid'),
        [issues],
    );
    const authRequiredIssues = useMemo(
        () => issues.filter((issue) => issue.kind === 'auth_required_for_resolution'),
        [issues],
    );
    const setValidationIssues = useMemo(
        () => issues.filter((issue) => issue.kind === 'lifting_set_invalid_value'),
        [issues],
    );
    const stepValidationIssues = useMemo(
        () => issues.filter((issue) => issue.kind === 'workout_step_invalid_value'),
        [issues],
    );
    const unresolvedIssues = useMemo(
        () => issues.filter((issue) => issue.kind === 'unresolved_not_found' || issue.kind === 'unresolved_ambiguous'),
        [issues],
    );
    const metricMismatchIssues = useMemo(
        () => issues.filter((issue) => issue.kind === 'strength_metric_mismatch'),
        [issues],
    );
    const parserIssues = useMemo(
        () => issues.filter((issue) => issue.kind === 'strength_parse_error'),
        [issues],
    );
    const displayLabelCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const option of options) {
            const key = getVisibleOptionKey(option);
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return counts;
    }, [options]);

    const panelRef=useRef<HTMLDivElement>(null);
    const dialogId=useId();
    useDialogFocus(open,panelRef,onClose,Boolean(resolvingKey));
    if (!open) return null;

    const handleResolve = async (issue: CompilePlanIssue, option: ApprovedExerciseOption) => {
        if (issue.lineIndex == null) {
            return;
        }

        const session = sessions.find((entry) => entry.id === issue.sessionId);
        if (!session || !catalog) {
            return;
        }

        const issueKey = buildIssueKey(issue);
        setResolvingKey(issueKey);

        try {
            const nextProtocol = replaceStrengthProtocolLineName(
                session.protocol,
                issue.lineIndex,
                formatStableExerciseProtocolLabel(catalog, option),
            );

            updateSession(session.id, { protocol: nextProtocol });
            setExerciseSelection(session.id, buildSelection(issue.lineIndex, option));
            await onRecompile();
        } finally {
            setResolvingKey('');
        }
    };

    const openSessionEditor = (sessionId: string) => {
        onClose();
        selectSession(sessionId);
    };

    return (
        <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm" onClick={onClose}>
            <div
                ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={dialogId} tabIndex={-1}
                className="flex max-h-[calc(100dvh-2rem)] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-builder-border bg-builder-bg shadow-2xl"
                onClick={(event) => event.stopPropagation()}
            >
                <div className="flex items-center justify-between border-b border-builder-border px-6 py-4">
                    <div>
                        <h3 id={dialogId} className="text-lg font-builder font-semibold text-builder-text">Current Plan Errors</h3>
                        <p className="mt-1 text-sm font-builder text-builder-muted">
                            Final save is blocked until these plan, session, lifting exercise, and workout step issues are fixed.
                        </p>
                    </div>
                    <button type="button" aria-label="Close plan errors" onClick={onClose} className="grid shrink-0 place-items-center rounded-xl p-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-builder-muted transition-colors hover:bg-builder-surface hover:text-builder-text">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5 space-y-6">
                    {loadError && (
                        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm font-builder text-red-300">
                            {loadError}
                        </div>
                    )}

                    {planIssues.length > 0 && (
                        <section className="space-y-3">
                            <div className="flex items-center gap-2 text-sm font-builder font-semibold text-builder-text">
                                <AlertCircle className="h-4 w-4 text-red-300" />
                                Plan Issues
                            </div>
                            {planIssues.map((issue) => (
                                <div key={buildIssueKey(issue)} className="rounded-2xl border border-red-500/25 bg-red-500/10 px-4 py-4">
                                    <p className="text-sm font-builder font-semibold text-builder-text">{issue.message}</p>
                                    {issue.rawValue ? (
                                        <p className="mt-2 text-xs font-builder text-builder-muted">
                                            <span className="font-semibold text-builder-text">Current value:</span> {issue.rawValue}
                                        </p>
                                    ) : null}
                                </div>
                            ))}
                        </section>
                    )}

                    {sessionIssues.length > 0 && (
                        <section className="space-y-3">
                            <div className="flex items-center gap-2 text-sm font-builder font-semibold text-builder-text">
                                <AlertCircle className="h-4 w-4 text-red-300" />
                                Session Issues
                            </div>
                            {sessionIssues.map((issue) => (
                                <div key={buildIssueKey(issue)} className="rounded-2xl border border-red-500/25 bg-red-500/10 px-4 py-4">
                                    <div className="flex items-start justify-between gap-4">
                                        <div className="space-y-1">
                                            <p className="text-sm font-builder font-semibold text-builder-text">
                                                {issue.sessionLabel}
                                            </p>
                                            <p className="text-xs font-builder text-builder-muted">{issue.message}</p>
                                        </div>
                                        <button
                                            onClick={() => openSessionEditor(issue.sessionId)}
                                            className="rounded-xl border border-builder-border px-3 py-2 text-xs font-builder font-medium text-builder-text-secondary transition-colors hover:bg-builder-surface-hover hover:text-builder-text"
                                        >
                                            Open Session
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </section>
                    )}

                    {authRequiredIssues.length > 0 && (
                        <section className="space-y-3">
                            <div className="flex items-center gap-2 text-sm font-builder font-semibold text-builder-text">
                                <AlertCircle className="h-4 w-4 text-amber-400" />
                                Exercise Resolution Sign-In
                            </div>
                            {authRequiredIssues.map((issue) => (
                                <div key={buildIssueKey(issue)} className="rounded-2xl border border-builder-border bg-builder-surface/50 px-4 py-4">
                                    <div className="flex items-start justify-between gap-4">
                                        <div className="space-y-1">
                                            <p className="text-sm font-builder font-semibold text-builder-text">
                                                {issue.sessionLabel}
                                            </p>
                                            <p className="text-xs font-builder text-builder-muted">{issue.message}</p>
                                        </div>
                                        <button
                                            onClick={() => openSessionEditor(issue.sessionId)}
                                            className="rounded-xl border border-builder-border px-3 py-2 text-xs font-builder font-medium text-builder-text-secondary transition-colors hover:bg-builder-surface-hover hover:text-builder-text"
                                        >
                                            Open Session
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </section>
                    )}

                    {parserIssues.length > 0 && (
                        <section className="space-y-3">
                            <div className="flex items-center gap-2 text-sm font-builder font-semibold text-builder-text">
                                <AlertCircle className="h-4 w-4 text-amber-400" />
                                Strength Parser Issues
                            </div>
                            {parserIssues.map((issue) => (
                                <div key={buildIssueKey(issue)} className="rounded-2xl border border-builder-border bg-builder-surface/50 px-4 py-4">
                                    <div className="flex items-start justify-between gap-4">
                                        <div className="space-y-1">
                                            <p className="text-sm font-builder font-semibold text-builder-text">
                                                {issue.sessionLabel}
                                            </p>
                                            <p className="text-xs font-builder text-builder-muted">{issue.message}</p>
                                        </div>
                                        <button
                                            onClick={() => openSessionEditor(issue.sessionId)}
                                            className="rounded-xl border border-builder-border px-3 py-2 text-xs font-builder font-medium text-builder-text-secondary transition-colors hover:bg-builder-surface-hover hover:text-builder-text"
                                        >
                                            Open Session
                                        </button>
                                    </div>
                                    <pre className="mt-3 whitespace-pre-wrap rounded-xl bg-builder-bg/70 px-3 py-2 text-xs text-builder-text-secondary">
                                        {issue.rawLine}
                                    </pre>
                                </div>
                            ))}
                        </section>
                    )}

                    {metricMismatchIssues.length > 0 && (
                        <section className="space-y-3">
                            <div className="flex items-center gap-2 text-sm font-builder font-semibold text-builder-text">
                                <AlertCircle className="h-4 w-4 text-amber-400" />
                                Strength Metric Mismatches
                            </div>
                            {metricMismatchIssues.map((issue) => (
                                <div key={buildIssueKey(issue)} className="rounded-2xl border border-builder-border bg-builder-surface/50 px-4 py-4">
                                    <div className="flex items-start justify-between gap-4">
                                        <div className="space-y-1">
                                            <p className="text-sm font-builder font-semibold text-builder-text">
                                                {issue.sessionLabel}
                                            </p>
                                            <p className="text-xs font-builder text-builder-muted">{issue.message}</p>
                                        </div>
                                        <button
                                            onClick={() => openSessionEditor(issue.sessionId)}
                                            className="rounded-xl border border-builder-border px-3 py-2 text-xs font-builder font-medium text-builder-text-secondary transition-colors hover:bg-builder-surface-hover hover:text-builder-text"
                                        >
                                            Open Session
                                        </button>
                                    </div>
                                    <pre className="mt-3 whitespace-pre-wrap rounded-xl bg-builder-bg/70 px-3 py-2 text-xs text-builder-text-secondary">
                                        {issue.rawLine}
                                    </pre>
                                </div>
                            ))}
                        </section>
                    )}

                    {setValidationIssues.length > 0 && (
                        <section className="space-y-3">
                            <div className="flex items-center gap-2 text-sm font-builder font-semibold text-builder-text">
                                <AlertCircle className="h-4 w-4 text-red-300" />
                                Lifting Set Issues
                            </div>
                            {setValidationIssues.map((issue) => (
                                <div key={buildIssueKey(issue)} className="rounded-2xl border border-red-500/25 bg-red-500/10 px-4 py-4">
                                    <div className="flex items-start justify-between gap-4">
                                        <div className="space-y-1">
                                            <p className="text-sm font-builder font-semibold text-builder-text">
                                                {issue.sessionLabel}
                                            </p>
                                            <p className="text-xs font-builder text-builder-muted">
                                                {issue.exerciseName ? `${issue.exerciseName} · ` : ''}
                                                {issue.setNumber != null ? `Set ${issue.setNumber} · ` : ''}
                                                {issue.message}
                                            </p>
                                        </div>
                                        <button
                                            onClick={() => openSessionEditor(issue.sessionId)}
                                            className="rounded-xl border border-builder-border px-3 py-2 text-xs font-builder font-medium text-builder-text-secondary transition-colors hover:bg-builder-surface-hover hover:text-builder-text"
                                        >
                                            Open Session
                                        </button>
                                    </div>
                                    {issue.rawValue != null && issue.rawValue !== '' ? (
                                        <div className="mt-3 rounded-xl bg-builder-bg/70 px-3 py-2 text-xs text-builder-text-secondary">
                                            <span className="font-semibold text-builder-text">Bad value:</span> {issue.rawValue}
                                        </div>
                                    ) : null}
                                    <pre className="mt-3 whitespace-pre-wrap rounded-xl bg-builder-bg/70 px-3 py-2 text-xs text-builder-text-secondary">
                                        {issue.rawLine}
                                    </pre>
                                </div>
                            ))}
                        </section>
                    )}

                    {stepValidationIssues.length > 0 && (
                        <section className="space-y-3">
                            <div className="flex items-center gap-2 text-sm font-builder font-semibold text-builder-text">
                                <AlertCircle className="h-4 w-4 text-red-300" />
                                Workout Step Issues
                            </div>
                            {stepValidationIssues.map((issue) => (
                                <div key={buildIssueKey(issue)} className="rounded-2xl border border-red-500/25 bg-red-500/10 px-4 py-4">
                                    <div className="flex items-start justify-between gap-4">
                                        <div className="space-y-1">
                                            <p className="text-sm font-builder font-semibold text-builder-text">
                                                {issue.sessionLabel}
                                            </p>
                                            <p className="text-xs font-builder text-builder-muted">
                                                {issue.field ? `${issue.field.replace(/_/g, ' ')} · ` : ''}
                                                {issue.message}
                                            </p>
                                        </div>
                                        <button
                                            onClick={() => openSessionEditor(issue.sessionId)}
                                            className="rounded-xl border border-builder-border px-3 py-2 text-xs font-builder font-medium text-builder-text-secondary transition-colors hover:bg-builder-surface-hover hover:text-builder-text"
                                        >
                                            Open Session
                                        </button>
                                    </div>
                                    {issue.rawValue != null && issue.rawValue !== '' ? (
                                        <div className="mt-3 rounded-xl bg-builder-bg/70 px-3 py-2 text-xs text-builder-text-secondary">
                                            <span className="font-semibold text-builder-text">Bad value:</span> {issue.rawValue}
                                        </div>
                                    ) : null}
                                    {issue.rawLine ? (
                                        <pre className="mt-3 whitespace-pre-wrap rounded-xl bg-builder-bg/70 px-3 py-2 text-xs text-builder-text-secondary">
                                            {issue.rawLine}
                                        </pre>
                                    ) : null}
                                </div>
                            ))}
                        </section>
                    )}

                    <section className="space-y-3">
                        <div className="flex items-center gap-2 text-sm font-builder font-semibold text-builder-text">
                            <CheckCircle2 className="h-4 w-4 text-builder-accent" />
                            Unresolved Lifting Rows
                        </div>

                        {unresolvedIssues.length === 0 ? (
                            <div className="rounded-2xl border border-builder-border bg-builder-surface/40 px-4 py-5 text-sm font-builder text-builder-muted">
                                No unresolved lifting rows remain.
                            </div>
                        ) : (
                            unresolvedIssues.map((issue) => {
                                const key = buildIssueKey(issue);
                                const query = queries[key] ?? issue.exerciseName ?? '';
                                const filteredOptions = searchApprovedExerciseOptions(options, query).slice(0, 8);

                                return (
                                    <div key={key} className="rounded-2xl border border-builder-border bg-builder-surface/50 px-4 py-4">
                                        <div className="space-y-1">
                                            <p className="text-sm font-builder font-semibold text-builder-text">
                                                {issue.sessionLabel}
                                            </p>
                                            <p className="text-xs font-builder text-builder-muted">
                                                {issue.kind === 'unresolved_ambiguous'
                                                    ? 'Exact input matched multiple approved exercises.'
                                                    : 'Exact input did not match any approved exercise.'}
                                            </p>
                                        </div>

                                        <div className="mt-3 rounded-xl bg-builder-bg/70 px-3 py-2 text-xs text-builder-text-secondary">
                                            <span className="font-semibold text-builder-text">Imported name:</span> {issue.exerciseName || issue.rawLine}
                                        </div>

                                        <div className="mt-4 rounded-2xl border border-builder-border bg-builder-bg/60 px-3 py-3">
                                            <div className="flex items-center gap-2">
                                                <Search className="h-4 w-4 text-builder-muted" />
                                                <input
                                                    value={query}
                                                    onChange={(event) => setQueries((current) => ({ ...current, [key]: event.target.value }))}
                                                    placeholder="Search official or custom exercises"
                                                    className="w-full bg-transparent text-sm text-builder-text outline-none placeholder:text-builder-muted"
                                                />
                                            </div>

                                            {loading ? (
                                                <p className="mt-3 text-xs font-builder text-builder-muted">Loading approved exercises…</p>
                                            ) : (
                                                <div className="mt-3 space-y-2">
                                                    {filteredOptions.map((option) => (
                                                        <button
                                                            key={`${option.sourceType}:${option.sourceId}`}
                                                            onClick={() => handleResolve(issue, option)}
                                                            disabled={resolvingKey === key}
                                                            className="flex w-full items-center justify-between rounded-xl border border-builder-border px-3 py-2 text-left transition-colors hover:bg-builder-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
                                                        >
                                                            <div>
                                                                <p className="text-sm font-builder text-builder-text">{option.displayLabel}</p>
                                                                {option.equipmentLabel && (
                                                                    <p className="text-[11px] font-builder text-builder-text-secondary">{option.equipmentLabel}</p>
                                                                )}
                                                                {(displayLabelCounts.get(getVisibleOptionKey(option)) ?? 0) > 1 && (
                                                                    <p className="text-[11px] font-builder text-builder-muted">{option.deterministicLabel}</p>
                                                                )}
                                                                <p className="text-[11px] font-builder uppercase tracking-wider text-builder-muted">
                                                                    {option.sourceType === 'official' ? 'Official Catalog' : 'Your Custom Exercise'}
                                                                </p>
                                                            </div>
                                                            <span className="text-xs font-builder font-medium text-builder-accent">
                                                                Use
                                                            </span>
                                                        </button>
                                                    ))}

                                                    {filteredOptions.length === 0 && (
                                                        <p className="text-xs font-builder text-builder-muted">
                                                            No approved exercises matched this search.
                                                        </p>
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        {issue.matches.length > 0 && (
                                            <div className="mt-4">
                                                <p className="text-[11px] font-builder uppercase tracking-wider text-builder-muted">
                                                    Exact Matches
                                                </p>
                                                <div className="mt-2 flex flex-wrap gap-2">
                                                    {issue.matches.map((match) => (
                                                        <span
                                                            key={`${match.sourceType}:${match.sourceId}`}
                                                            className="rounded-full border border-builder-border px-3 py-1 text-xs font-builder text-builder-text-secondary"
                                                        >
                                                            {match.displayLabel}
                                                            {match.equipmentLabel ? ` · ${match.equipmentLabel}` : ''}
                                                            {(displayLabelCounts.get(getVisibleOptionKey(match)) ?? 0) > 1
                                                                ? ` · ${match.deterministicLabel}`
                                                                : ''}
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </section>
                </div>
            </div>
        </div>
    );
};

export default CompileReviewModal;
