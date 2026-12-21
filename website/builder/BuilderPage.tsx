"use client";

import { buildBuilderPlanSignature } from './draftSignature';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
    DndContext,
    DragOverlay,
    MouseSensor,
    TouchSensor,
    KeyboardSensor,
    useSensor,
    useSensors,
    type DragStartEvent,
    type DragEndEvent,
} from '@dnd-kit/core';
import BuilderHeader from './BuilderHeader';
import BuilderSidebar from './BuilderSidebar';
import BuilderCanvas from './BuilderCanvas';
import { SessionEditor, AIModal } from './SessionEditor';
import PremadeTemplatesSection from './PremadeTemplatesSection';
import BuilderAssistantDrawer from './BuilderAssistantDrawer';
import { buildSessionFromTemplate } from './templateDefaults';
import { useBuilderStore } from './store';
import { useAuth } from './useAuth';
import { loadDevicePlanIntoBuilder } from './devicePlanImport';
import type { SessionDurationCapabilities } from './sessionDuration';
import type {
    BuilderExerciseSelection,
    NutritionTarget,
    SavedRoutine,
    Session,
    WorkoutTemplate,
} from './types';

type StartupLoadState = 'idle' | 'loading' | 'loaded' | 'failed';
type BuilderPresentation = 'fullscreen' | 'embedded';

// Below lg the toolbox opens as an overlay drawer instead of an in-flow column.
const TOOLBOX_OVERLAY_QUERY = '(max-width: 1023.98px)';

function isToolboxOverlayViewport() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia(TOOLBOX_OVERLAY_QUERY).matches;
}

function getCurrentBuilderPlanSignature(): string {
    const state = useBuilderStore.getState();
    return buildBuilderPlanSignature({
        name: state.name,
        description: state.description,
        sessions: state.sessions,
        weekCount: state.weekCount,
        nutritionTargets: state.nutritionTargets,
        exerciseSelectionsBySession: state.exerciseSelectionsBySession,
    });
}

/**
 * Phones only: hides the Builder header while the planner is scrolled down and
 * brings it back on a scroll up or near the top, like a browser's own toolbar.
 * Hiding the header makes the planner taller, which can nudge its scroll
 * position; changes right after a toggle are ignored so that can't flip it back.
 */
const PHONE_HEADER_QUERY = '(max-width: 639px)';
function usePhoneHeaderAutoHide() {
    const [collapsed, setCollapsed] = useState(false);
    const collapsedRef = useRef(false);
    const lastTop = useRef(0);
    const travel = useRef(0);
    const settleUntil = useRef(0);
    const reconcileTimer = useRef<number | null>(null);

    useEffect(() => () => {
        if (reconcileTimer.current !== null) window.clearTimeout(reconcileTimer.current);
    }, []);

    const onScrollCapture = useCallback((event: React.UIEvent<HTMLElement>) => {
        const target = event.target as HTMLElement;
        if (!target.hasAttribute?.('data-builder-planner-scroll')) return;
        const top = target.scrollTop;
        const delta = top - lastTop.current;
        lastTop.current = top;
        if (typeof window === 'undefined' || !window.matchMedia(PHONE_HEADER_QUERY).matches) return;
        const now = Date.now();
        if (now < settleUntil.current) {
            // Ignored for now, but if the planner is back near the top once the
            // pause ends (a quick fling up), bring the header back then.
            if (reconcileTimer.current === null) {
                reconcileTimer.current = window.setTimeout(() => {
                    reconcileTimer.current = null;
                    if (collapsedRef.current && target.isConnected && target.scrollTop < 48) {
                        collapsedRef.current = false;
                        travel.current = 0;
                        setCollapsed(false);
                    }
                }, settleUntil.current - now + 16);
            }
            return;
        }
        // Count travel in one direction; a change of direction starts again.
        travel.current = Math.sign(delta) === Math.sign(travel.current) ? travel.current + delta : delta;
        let next: boolean | null = null;
        if (top < 48) next = false;
        else if (travel.current > 24 && top > 96) next = true;
        else if (travel.current < -32) next = false;
        if (next === null || next === collapsedRef.current) return;
        collapsedRef.current = next;
        settleUntil.current = now + 350;
        travel.current = 0;
        setCollapsed(next);
    }, []);

    return { collapsed, onScrollCapture };
}

const BuilderPage: React.FC<{
    presentation?: BuilderPresentation;
    durationCapabilities?: SessionDurationCapabilities | null;
}> = ({ presentation = 'fullscreen', durationCapabilities = null }) => {
    const addSession = useBuilderStore((s) => s.addSession);
    const addSessionFromRoutine = useBuilderStore((s) => s.addSessionFromRoutine);
    const importSakerJSON = useBuilderStore((s) => s.importSakerJSON);
    const sessions = useBuilderStore((s) => s.sessions);
    const name = useBuilderStore((s) => s.name);
    const description = useBuilderStore((s) => s.description);
    const weekCount = useBuilderStore((s) => s.weekCount);
    const nutritionTargets = useBuilderStore((s) => s.nutritionTargets);
    const exerciseSelectionsBySession = useBuilderStore((s) => s.exerciseSelectionsBySession);
    const selectedSessionId = useBuilderStore((s) => s.selectedSessionId);
    const setDurationCapabilities = useBuilderStore((s) => s.setDurationCapabilities);
    const localPersistenceError = useBuilderStore((s) => s.localPersistenceError);
    const { user, loading: authLoading } = useAuth();
    const [aiModalOpen, setAiModalOpen] = useState(false);
    const [activeDragLabel, setActiveDragLabel] = useState<string | null>(null);
    const [startupLoadState, setStartupLoadState] = useState<StartupLoadState>('idle');
    const [startupLoadMessage, setStartupLoadMessage] = useState<string | null>(null);
    const cleanPlanSignature = useBuilderStore((s) => s.cleanPlanSignature);
    const setCleanPlanSignature = useBuilderStore((s) => s.setCleanPlanSignature);
    const [focusMode, setFocusMode] = useState(false);
    const phoneHeader = usePhoneHeaderAutoHide();
    const [toolboxCollapsed, setToolboxCollapsed] = useState(false);
    const [assistantOpen, setAssistantOpen] = useState(false);
    const [assistantSeed, setAssistantSeed] = useState<{ id: number; text: string } | null>(null);
    // Mounted on first open, then kept (hidden) so the chat survives closing.
    const [assistantMounted, setAssistantMounted] = useState(false);
    const [assistantReload, setAssistantReload] = useState<{
        status: 'idle' | 'loading' | 'reloaded' | 'stale' | 'failed';
        message?: string;
    }>({ status: 'idle' });
    const reactDndContextId = useId();
    const dndContextId = `builder-dnd-${reactDndContextId.replaceAll(':', '')}`;
    const startupLoadAttemptUserIdRef = useRef<string | null>(null);
    const preFocusToolboxCollapsedRef = useRef(false);
    const planSignature = useMemo(() => buildBuilderPlanSignature({
        name,
        description,
        sessions,
        weekCount,
        nutritionTargets,
        exerciseSelectionsBySession,
    }), [description, exerciseSelectionsBySession, name, nutritionTargets, sessions, weekCount]);
    const planHasUnsavedChanges = cleanPlanSignature != null && planSignature !== cleanPlanSignature;
    const markCurrentPlanClean = useCallback(() => {
        setCleanPlanSignature(getCurrentBuilderPlanSignature());
    }, []);

    // Replaces the Builder with the plan saved in Saker (after an approved change).
    const reloadSavedPlan = useCallback(async () => {
        setAssistantReload({ status: 'loading' });
        try {
            const { importResult } = await loadDevicePlanIntoBuilder({ importSakerJSON });
            if (importResult.status === 'success' || importResult.status === 'review') {
                markCurrentPlanClean();
                setAssistantReload({ status: 'reloaded' });
                return;
            }
            setAssistantReload({
                status: 'failed',
                message: importResult.status === 'auth_required' ? importResult.message : importResult.error,
            });
        } catch {
            setAssistantReload({ status: 'failed' });
        }
    }, [importSakerJSON, markCurrentPlanClean]);

    const handleAssistantPlanChanged = useCallback(() => {
        // Never overwrite unsaved edits silently; ask in the drawer instead.
        if (planHasUnsavedChanges) {
            setAssistantReload({ status: 'stale' });
            return;
        }
        void reloadSavedPlan();
    }, [planHasUnsavedChanges, reloadSavedPlan]);

    // Mouse drags start after a small move. Touch drags need a short press so a
    // swipe still scrolls the toolbox and planner on iPad.
    const sensors = useSensors(
        useSensor(MouseSensor, {
            activationConstraint: { distance: 5 },
        }),
        useSensor(TouchSensor, {
            activationConstraint: { delay: 200, tolerance: 8 },
        }),
        useSensor(KeyboardSensor),
    );

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
        const query = window.matchMedia(TOOLBOX_OVERLAY_QUERY);
        if (query.matches) setToolboxCollapsed(true);
        const handleChange = (event: MediaQueryListEvent) => {
            if (event.matches) setToolboxCollapsed(true);
        };
        query.addEventListener('change', handleChange);
        return () => query.removeEventListener('change', handleChange);
    }, []);

    const handleDragStart = (event: DragStartEvent) => {
        const template = event.active.data.current?.template as WorkoutTemplate | undefined;
        const routine = event.active.data.current?.routine as SavedRoutine | undefined;
        if (template) setActiveDragLabel(template.label);
        else if (routine) setActiveDragLabel(routine.name);
    };

    const handleDragEnd = (event: DragEndEvent) => {
        setActiveDragLabel(null);

        const { active, over } = event;
        if (!over) return;

        const day = over.data.current?.day as string | undefined;
        if (!day) return;

        // The overlay toolbox covers part of the planner; close it after a drop.
        if (isToolboxOverlayViewport()) setToolboxCollapsed(true);

        // Check if it's a template drag
        const template = active.data.current?.template as WorkoutTemplate | undefined;
        if (template) {
            addSession(buildSessionFromTemplate(template, day));
            return;
        }

        // Check if it's a routine drag
        const routine = active.data.current?.routine as SavedRoutine | undefined;
        if (routine) {
            addSessionFromRoutine(routine.id, day);
            return;
        }
    };

    const setBuilderFocusMode = useCallback((enabled: boolean) => {
        setFocusMode((current) => {
            if (current === enabled) return current;

            if (enabled) {
                preFocusToolboxCollapsedRef.current = toolboxCollapsed;
                setToolboxCollapsed(true);
                if (presentation === 'embedded' && typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('saker-platform:set-sidebar-collapsed', {
                        detail: { collapsed: true },
                    }));
                }
            } else {
                setToolboxCollapsed(preFocusToolboxCollapsedRef.current);
            }

            return enabled;
        });
    }, [presentation, toolboxCollapsed]);

    useEffect(() => {
        if (cleanPlanSignature === null) setCleanPlanSignature(planSignature);
    }, [planSignature,cleanPlanSignature,setCleanPlanSignature]);

    useEffect(() => {
        setDurationCapabilities(durationCapabilities);
    }, [durationCapabilities, setDurationCapabilities]);

    useEffect(() => {
        if (!planHasUnsavedChanges || typeof window === 'undefined') {
            return undefined;
        }

        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = '';
            return '';
        };

        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [planHasUnsavedChanges]);

    useEffect(() => {
        if (authLoading) return undefined;

        if (!user) {
            startupLoadAttemptUserIdRef.current = null;
            setStartupLoadState('idle');
            setStartupLoadMessage(null);
            return undefined;
        }

        if (sessions.length > 0 || name !== '') {
            setStartupLoadState((current) => current === 'loading' ? 'loaded' : current);
            return undefined;
        }

        if (startupLoadAttemptUserIdRef.current === user.id) {
            return undefined;
        }

        let cancelled = false;
        startupLoadAttemptUserIdRef.current = user.id;
        setStartupLoadState('loading');
        setStartupLoadMessage(null);

        loadDevicePlanIntoBuilder({
            importSakerJSON,
            canImport: () => {
                const current = useBuilderStore.getState();
                return current.sessions.length === 0 && current.name === '';
            },
        })
            .then(({ importResult }) => {
                if (cancelled) return;

                if (importResult.status === 'success') {
                    markCurrentPlanClean();
                    setStartupLoadState('loaded');
                    return;
                }

                if (importResult.status === 'review') {
                    markCurrentPlanClean();
                    setStartupLoadState('loaded');
                    setStartupLoadMessage('Loaded your current plan. Review lifting exercise issues before sending.');
                    return;
                }

                if (importResult.status === 'auth_required') {
                    markCurrentPlanClean();
                    setStartupLoadState('loaded');
                    setStartupLoadMessage(importResult.message);
                    return;
                }

                const current = useBuilderStore.getState();
                if (current.sessions.length > 0 || current.name !== '') {
                    setStartupLoadState('loaded');
                    setStartupLoadMessage(importResult.error);
                    return;
                }

                setStartupLoadState('failed');
                setStartupLoadMessage(importResult.error);
            })
            .catch((error: any) => {
                if (cancelled) return;
                setStartupLoadState('failed');
                setStartupLoadMessage(error?.message || 'Could not load your active Saker plan.');
            });

        return () => {
            cancelled = true;
        };
    }, [authLoading, importSakerJSON, markCurrentPlanClean, name, sessions.length, user]);

    return (
        <DndContext
            id={dndContextId}
            sensors={sensors}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
        >
            <div
                className={[
                    presentation === 'embedded' ? 'absolute inset-0' : 'fixed inset-0',
                    'flex flex-col bg-builder-bg font-builder text-builder-text',
                ].join(' ')}
            >
                <div
                    className={selectedSessionId ? 'pointer-events-none select-none flex min-h-0 flex-1 flex-col' : 'flex min-h-0 flex-1 flex-col'}
                    aria-hidden={selectedSessionId ? true : undefined}
                >
                    <BuilderHeader
                        focusMode={focusMode}
                        onFocusModeChange={setBuilderFocusMode}
                        onGenerateAI={() => setAiModalOpen(true)}
                        onPlanSaved={markCurrentPlanClean}
                        showAuthAction={presentation !== 'embedded'}
                        hasUnsavedChanges={planHasUnsavedChanges}
                        phoneCollapsed={phoneHeader.collapsed}
                        assistantOpen={assistantOpen}
                        onToggleAssistant={() => {
                            const next = !assistantOpen;
                            setAssistantOpen(next);
                            if (next) {
                                setAssistantMounted(true);
                                setAssistantReload({ status: 'idle' });
                                // Give the planner room: collapse the toolbox.
                                setToolboxCollapsed(true);
                            }
                        }}
                    />
                    {localPersistenceError ? <p role="alert" className="border-b border-amber-400/20 bg-amber-400/10 px-4 py-2 text-sm text-amber-200">{localPersistenceError}</p> : null}

                    <div className="relative flex min-h-0 flex-1 overflow-hidden" onScrollCapture={phoneHeader.onScrollCapture}>
                        <BuilderSidebar
                            collapsed={toolboxCollapsed}
                            onCollapsedChange={(collapsed) => {
                                setToolboxCollapsed(collapsed);
                                if (!collapsed && focusMode) {
                                    setFocusMode(false);
                                }
                            }}
                        />
                        <BuilderCanvas />
                        {assistantMounted ? (
                            <BuilderAssistantDrawer
                                open={assistantOpen}
                                onClose={() => setAssistantOpen(false)}
                                hasUnsavedChanges={planHasUnsavedChanges}
                                seedPrompt={assistantSeed}
                                onPlanChanged={handleAssistantPlanChanged}
                                reloadState={{
                                    ...assistantReload,
                                    onReload: () => void reloadSavedPlan(),
                                }}
                            />
                        ) : null}
                    </div>
                </div>

                {/* Session Editor */}
                <SessionEditor />

                {/* AI Modal */}
                <AIModal
                    open={aiModalOpen}
                    onClose={() => setAiModalOpen(false)}
                    onAskAssistant={(prompt) => {
                        setAiModalOpen(false);
                        setAssistantSeed((current) => ({ id: (current?.id ?? 0) + 1, text: prompt }));
                        setAssistantOpen(true);
                        setAssistantMounted(true);
                        setAssistantReload({ status: 'idle' });
                        setToolboxCollapsed(true);
                    }}
                />

                {/* Premade Templates (shown when builder is empty) */}
                <PremadeTemplatesSection
                    startupLoadState={startupLoadState}
                    startupLoadMessage={startupLoadMessage}
                />

                {/* Drag Overlay */}
                <DragOverlay>
                    {activeDragLabel && (
                        <div className="px-4 py-3 rounded-2xl border border-builder-accent/50 bg-builder-surface shadow-xl shadow-builder-accent/10 font-builder text-sm text-builder-text pointer-events-none">
                            {activeDragLabel}
                        </div>
                    )}
                </DragOverlay>
            </div>
        </DndContext>
    );
};

export default BuilderPage;
