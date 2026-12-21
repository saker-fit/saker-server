import React, { useState } from 'react';
import { reportDiagnostic } from '../lib/security/diagnostics.ts';
import { Zap, Dumbbell, Wind, Calendar, Clock, ChevronRight, Plus, type LucideIcon } from 'lucide-react';
import { PREMADE_TEMPLATES, type PremadeTemplate, type PremadeTemplateCategory } from './premadeTemplates';
import { useBuilderStore } from './store';
import { supabase } from './supabaseClient';
import { buildPremadeOfficialSelections } from './premadeStrengthResolution';
import { compileBuilderPlan } from '../lib/plans/builderCompile';
import { loadApprovedExerciseCatalog } from '../lib/exercises/approvedCatalog';

/* ─── Icon Map ─────────────────────────────────────────────────── */

const iconMap: Record<PremadeTemplate['icon'], LucideIcon> = {
    hybrid: Zap,
    strength: Dumbbell,
    endurance: Wind,
};

/* ─── Single Card ──────────────────────────────────────────────── */

const TemplateCard: React.FC<{ template: PremadeTemplate; onLoad: (t: PremadeTemplate) => void }> = ({
    template,
    onLoad,
}) => {
    const Icon = iconMap[template.icon];

    return (
        <button
            onClick={() => onLoad(template)}
            className="group relative flex flex-col items-start text-left w-full rounded-2xl border border-builder-border bg-builder-surface/60 backdrop-blur-sm p-6 transition-all duration-300 hover:border-opacity-60 hover:shadow-2xl hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-builder-accent/50"
            style={{
                ['--card-accent' as string]: template.accentColor,
            }}
        >
            {/* Glow effect on hover */}
            <div
                className="pointer-events-none absolute inset-0 rounded-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-500"
                style={{
                    background: `radial-gradient(ellipse at 30% 0%, ${template.accentColor}08 0%, transparent 60%)`,
                }}
            />

            {/* Top row: icon + weeks badge */}
            <div className="relative flex w-full items-center justify-between mb-4">
                <div
                    className="flex items-center justify-center w-10 h-10 rounded-xl"
                    style={{ backgroundColor: `${template.accentColor}18` }}
                >
                    <Icon className="w-5 h-5" style={{ color: template.accentColor }} />
                </div>
                <span
                    className="text-xs font-builder font-semibold px-2.5 py-1 rounded-full"
                    style={{
                        backgroundColor: `${template.accentColor}15`,
                        color: template.accentColor,
                    }}
                >
                    {template.weeks} Weeks
                </span>
            </div>

            {/* Title */}
            <h3 className="relative text-base font-builder font-semibold text-builder-text mb-1 group-hover:text-white transition-colors">
                {template.name}
            </h3>

            {/* Tagline */}
            <p className="relative text-sm font-builder text-builder-text-secondary mb-3">
                {template.tagline}
            </p>

            {/* Description */}
            <p className="relative text-xs font-builder text-builder-muted leading-relaxed mb-4 flex-1">
                {template.description}
            </p>

            {/* Meta row */}
            <div className="relative flex items-center gap-4 text-xs font-builder text-builder-muted mb-4">
                <span className="flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5" />
                    {template.daysPerWeek} days/wk
                </span>
                <span className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    {template.weeks * 7} days total
                </span>
            </div>

            {/* Tags */}
            <div className="relative flex flex-wrap gap-1.5 mb-5">
                {template.tags.map((tag) => (
                    <span
                        key={tag}
                        className="text-[10px] font-builder font-medium px-2 py-0.5 rounded-md bg-builder-surface-hover text-builder-text-secondary"
                    >
                        {tag}
                    </span>
                ))}
            </div>

            {/* CTA */}
            <div
                className="relative flex items-center gap-1.5 text-sm font-builder font-semibold transition-all duration-200 group-hover:gap-2.5"
                style={{ color: template.accentColor }}
            >
                Load into Builder
                <ChevronRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
            </div>
        </button>
    );
};

/* ─── Premade Templates Section ────────────────────────────────── */

const CATEGORY_FILTERS: { id: PremadeTemplateCategory | 'all'; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'running', label: 'Running' },
    { id: 'strength', label: 'Strength' },
    { id: 'hybrid', label: 'Hybrid' },
    { id: 'cycling', label: 'Cycling' },
    { id: 'general', label: 'Fat loss & busy weeks' },
];

interface PremadeTemplatesSectionProps {
    startupLoadState?: 'idle' | 'loading' | 'loaded' | 'failed';
    startupLoadMessage?: string | null;
}

const PremadeTemplatesSection: React.FC<PremadeTemplatesSectionProps> = ({
    startupLoadState = 'idle',
    startupLoadMessage = null,
}) => {
    const importSakerJSON = useBuilderStore((s) => s.importSakerJSON);
    const addWeek = useBuilderStore((s) => s.addWeek);
    const setName = useBuilderStore((s) => s.setName);
    const setExerciseSelections = useBuilderStore((s) => s.setExerciseSelections);
    const sessions = useBuilderStore((s) => s.sessions);
    const name = useBuilderStore((s) => s.name);
    const [category, setCategory] = useState<PremadeTemplateCategory | 'all'>('all');
    const visibleTemplates = category === 'all'
        ? PREMADE_TEMPLATES
        : PREMADE_TEMPLATES.filter((template) => template.category === category);

    // Hide once a plan is loaded or blank plan was started
    if (sessions.length > 0 || name !== '') return null;

    if (startupLoadState === 'loading') {
        return (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-builder-bg/80 p-4 backdrop-blur-sm">
                <div className="flex flex-col items-center gap-4 rounded-2xl border border-builder-border bg-builder-surface/70 px-8 py-7 shadow-2xl shadow-black/40">
                    <svg className="h-5 w-5 animate-spin text-builder-accent" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    <div className="text-center">
                        <p className="text-sm font-builder font-semibold text-builder-text">Loading your current Saker plan</p>
                        <p className="mt-1 text-xs font-builder text-builder-muted">Checking the active plan on your account.</p>
                    </div>
                </div>
            </div>
        );
    }

    const handleLoad = async (template: PremadeTemplate) => {
        const plan = template.build();
        const json = JSON.stringify(plan);
        const result = await importSakerJSON(json);
        const importedWithReviewIssues = result.status === 'review';
        if (result.status === 'error') {
            reportDiagnostic('builder.premade', 'failed', result.error);
            return;
        }
        if (result.status === 'auth_required') {
            reportDiagnostic('builder.premade', 'review_required', undefined, 'warn');
            return;
        }

        const importedSessions = useBuilderStore.getState().sessions;
        const hasStrengthSessions = importedSessions.some((session) => session.type === 'strength' || session.type.startsWith('Strength:'));
        if (!hasStrengthSessions) {
            return;
        }

        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.user) {
            return;
        }

        try {
            const approvedCatalog = await loadApprovedExerciseCatalog(supabase as any, session.user.id);
            const premadeSelections = buildPremadeOfficialSelections(importedSessions, approvedCatalog);

            for (const [sessionId, selections] of Object.entries(premadeSelections)) {
                setExerciseSelections(sessionId, selections);
            }

            const compileResult = compileBuilderPlan({
                sessions: useBuilderStore.getState().sessions,
                selectionsBySession: useBuilderStore.getState().exerciseSelectionsBySession,
                approvedCatalog,
            });

            if (compileResult.status === 'review') {
                reportDiagnostic('builder.premade', 'review_required', undefined, 'warn');
            }
        } catch (error) {
            reportDiagnostic('builder.smart_pin', 'failed', error);
            if (importedWithReviewIssues) {
                reportDiagnostic('builder.premade', 'review_required', undefined, 'warn');
            }
        }
    };

    const handleBlankPlan = () => {
        setName('Untitled Plan');
        // Store starts with 1 week — add 3 more for a 4-week blank canvas
        addWeek();
        addWeek();
        addWeek();
    };

    return (
        // Absolute (not fixed) so it stays inside the Builder and never covers the
        // app's top navigation on tablets; start-aligned so tall content scrolls
        // from its top instead of being clipped.
        <div className="absolute inset-0 z-30 flex items-start justify-center overflow-y-auto overscroll-contain bg-builder-bg/80 backdrop-blur-sm">
            <div className="m-auto w-full max-w-4xl px-4 py-8 sm:px-6 sm:py-12">
                {/* Header */}
                <div className="text-center mb-10">
                    {startupLoadState === 'failed' && startupLoadMessage ? (
                        <div className="mx-auto mb-5 max-w-xl rounded-2xl border border-amber-400/25 bg-amber-500/10 px-4 py-3 text-sm font-builder text-amber-100">
                            {startupLoadMessage} Choose a baseline protocol or start with a blank plan.
                        </div>
                    ) : null}
                    <p className="text-xs font-builder font-semibold tracking-widest uppercase text-builder-accent mb-3">
                        Start Immediately
                    </p>
                    <h2 className="text-2xl md:text-3xl font-builder font-bold text-builder-text mb-3">
                        Load a Saker Baseline Protocol
                    </h2>
                    <p className="text-sm font-builder text-builder-muted max-w-lg mx-auto">
                        Pick a starter plan, make it yours, then send it to the Saker app or export a copy. All free.
                    </p>
                </div>

                {/* Filters */}
                <div className="mb-5 flex flex-wrap justify-center gap-2" role="group" aria-label="Filter starter plans">
                    {CATEGORY_FILTERS.map((filter) => (
                        <button
                            key={filter.id}
                            type="button"
                            aria-pressed={category === filter.id}
                            onClick={() => setCategory(filter.id)}
                            className={`min-h-9 rounded-full border px-3.5 text-xs font-builder font-semibold transition-colors pointer-coarse:min-h-11 ${
                                category === filter.id
                                    ? 'border-builder-accent bg-builder-accent/15 text-builder-text'
                                    : 'border-builder-border text-builder-muted hover:border-builder-muted/50 hover:text-builder-text'
                            }`}
                        >
                            {filter.label}
                        </button>
                    ))}
                </div>

                {/* Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 mb-8">
                    {visibleTemplates.map((tpl) => (
                        <TemplateCard key={tpl.id} template={tpl} onLoad={handleLoad} />
                    ))}
                </div>

                {/* Divider + hint */}
                <div className="flex items-center gap-4 mb-6">
                    <div className="flex-1 h-px bg-builder-border" />
                    <span className="text-xs font-builder text-builder-muted">
                        or start from scratch
                    </span>
                    <div className="flex-1 h-px bg-builder-border" />
                </div>

                {/* Blank plan button */}
                <div className="flex justify-center">
                    <button
                        onClick={handleBlankPlan}
                        className="group flex items-center gap-2.5 px-6 py-3 rounded-xl border border-builder-border bg-builder-surface/40 hover:bg-builder-surface hover:border-builder-muted/40 text-sm font-builder font-medium text-builder-text-secondary hover:text-builder-text transition-all duration-200"
                    >
                        <Plus className="w-4 h-4 text-builder-muted group-hover:text-builder-accent transition-colors" />
                        Start with a Blank Plan
                    </button>
                </div>
            </div>
        </div>
    );
};

export default PremadeTemplatesSection;
