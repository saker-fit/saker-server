import React, { useState, useCallback, useRef } from 'react';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useDraggable } from '@dnd-kit/core';
import {
    Dumbbell,
    Footprints,
    Bike,
    Waves,
    Wind,
    BookOpen,
    Trash2,
    Pencil,
    X,
    Check,
    ChevronDown,
    ChevronRight,
    PanelLeftClose,
    PanelLeftOpen,
    Plus,
} from 'lucide-react';
import type { GenericWorkoutType } from '../lib/templates/sessionTypes';
import type { WorkoutTemplate, SavedRoutine } from './types';
import { TYPE_OPTIONS, TYPE_OPTION_LABELS } from './types';
import { useBuilderStore } from './store';
import { useTemplateLibrary } from './useTemplateLibrary';
import { useAuth } from './useAuth';
import { getSessionTypeMetaFromLabel } from '../lib/templates/sessionTypes';
import { buildSessionFromTemplate } from './templateDefaults';

function addTemplateToSelectedDay(template:WorkoutTemplate) {
    const state=useBuilderStore.getState();
    state.addSession(buildSessionFromTemplate({...template,defaults:state.getTemplateDefaults(template)},state.selectedDays[0]??'1'));
}

// ─── Icon Resolver ──────────────────────────────────────────────

const ICON_MAP: Record<string, React.FC<{ className?: string }>> = {
    Dumbbell,
    Footprints,
    Bike,
    Waves,
    Wind,
    BookOpen,
};

// ─── Draggable Template Card ────────────────────────────────────

const TemplateCard: React.FC<{ template: WorkoutTemplate; onSaved?: () => void; isLoggedIn?: boolean }> = ({ template, onSaved, isLoggedIn }) => {
    const getTemplateDefaults = useBuilderStore((s) => s.getTemplateDefaults);
    const updateTemplateDefaults = useBuilderStore((s) => s.updateTemplateDefaults);
    const [editing, setEditing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const pendingSave = useRef<{ signature: string; id: string } | null>(null);
    const defaults = getTemplateDefaults(template);
    const selectedType = defaults.genericWorkoutType
        || template.genericWorkoutType
        || getSessionTypeMetaFromLabel(defaults.sessionTypeLabel || defaults.type || template.label).genericWorkoutType;
    const selectedTypeLabel = TYPE_OPTION_LABELS[selectedType] || selectedType;

    const [editType, setEditType] = useState<GenericWorkoutType>(selectedType);
    const [editDuration, setEditDuration] = useState('');
    const [editExercise, setEditExercise] = useState('');

    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
        id: template.id,
        data: { template: { ...template, defaults } },
    });

    const Icon = ICON_MAP[template.icon];
    const style: React.CSSProperties = {
        opacity: isDragging ? 0 : 1,
    };

    const openEditor = useCallback(() => {
        setEditType(selectedType);
        setEditDuration(String(defaults.duration ?? ''));
        setEditExercise(defaults.exercise || '');
        setEditing(true);
        setSaveError('');
    }, [defaults.duration, defaults.exercise, selectedType]);

    const handleSave = useCallback(async () => {
        const canPersist = isLoggedIn && template.templateId && template.templateVersionId;

        if (canPersist) {
            setSaving(true);
            setSaveError('');
            try {
                const signature = JSON.stringify([template.templateId,template.templateVersionId,editType,editDuration,editExercise]);
                if (pendingSave.current?.signature !== signature) pendingSave.current = {signature,id:crypto.randomUUID()};
                const response = await fetch('/api/builder/templates/edit', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({
                        requestId: pendingSave.current.id,
                        templateId: template.templateId,
                        templateVersionId: template.templateVersionId,
                        origin: template.origin || 'system',
                        edits: {
                            genericWorkoutType: editType,
                            defaultDurationMinutes: parseInt(editDuration) || 0,
                            name: editExercise,
                        },
                    }),
                });
                if (!response.ok) {
                    const data = await response.json().catch(() => ({}));
                    setSaveError(data.error || 'The template could not be saved. Please try again.');
                    return;
                } else {
                    pendingSave.current = null;
                    onSaved?.();
                }
            } catch (err) {
                setSaveError('The template could not be saved. Please try again.');
                return;
            } finally {
                setSaving(false);
            }
        } else {
            // Fallback: save to localStorage for unauthenticated users
            updateTemplateDefaults(template.id, {
                genericWorkoutType: editType,
                duration: parseInt(editDuration) || 0,
                exercise: editExercise,
            });
        }

        setEditing(false);
    }, [isLoggedIn, template, editType, editDuration, editExercise, onSaved, updateTemplateDefaults]);

    const handleCancel = () => {
        setEditType(selectedType);
        setEditDuration(String(defaults.duration ?? ''));
        setEditExercise(defaults.exercise || '');
        setEditing(false);
    };

    if (editing && template.canEditDefaults !== false) {
        return (
            <div className="space-y-2 overflow-hidden rounded-lg border border-builder-accent/30 bg-white/[0.03] px-3 py-3">
                {saveError ? <p role="alert" className="text-xs text-red-300">{saveError}</p> : null}
                <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-builder-text font-builder truncate">{template.label}</span>
                    <div className="flex items-center gap-1 shrink-0">
                        <button type="button" onClick={handleSave} disabled={saving} aria-label={`Save ${template.label} defaults`} className="grid place-items-center rounded-lg p-1 pointer-coarse:min-h-11 pointer-coarse:min-w-11 hover:bg-builder-accent/20 cursor-pointer disabled:opacity-40" title="Save">
                            <Check className="w-3.5 h-3.5 text-builder-accent" />
                        </button>
                        <button type="button" onClick={handleCancel} aria-label="Cancel editing defaults" className="grid place-items-center rounded-lg p-1 pointer-coarse:min-h-11 pointer-coarse:min-w-11 hover:bg-red-500/20 cursor-pointer" title="Cancel">
                            <X className="w-3.5 h-3.5 text-builder-muted" />
                        </button>
                    </div>
                </div>
                <select
                    value={editType}
                    onChange={(e) => setEditType(e.target.value as GenericWorkoutType)}
                    className="saker-product-field w-full px-2 py-1.5 text-xs font-builder appearance-none cursor-pointer"
                >
                    {TYPE_OPTIONS.map((type) => (
                        <option key={type} value={type}>
                            {TYPE_OPTION_LABELS[type] || type}
                        </option>
                    ))}
                </select>
                <div className="flex gap-2">
                    <input
                        type="number"
                        inputMode="numeric"
                        aria-label="Default duration in minutes"
                        value={editDuration}
                        onChange={(e) => setEditDuration(e.target.value)}
                        className="saker-product-field w-16 min-w-0 px-2 py-1.5 text-xs font-builder"
                        placeholder="min"
                    />
                    <input
                        type="text"
                        value={editExercise}
                        onChange={(e) => setEditExercise(e.target.value)}
                        className="saker-product-field min-w-0 flex-1 px-2 py-1.5 text-xs font-builder"
                        placeholder="Label"
                        aria-label="Default session label"
                    />
                </div>
            </div>
        );
    }

    return (
        <div
            ref={setNodeRef}
            style={style}
            {...listeners}
            {...attributes}
            className="group flex select-none items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-4 py-3 transition-colors hover:border-builder-accent/40 hover:bg-white/[0.06] cursor-grab active:cursor-grabbing touch-manipulation [-webkit-touch-callout:none]"
        >
            <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors"
                style={{ backgroundColor: `${template.color}18`, color: template.color }}
            >
                {Icon && <Icon className="w-5 h-5" />}
            </div>
            <div className="flex flex-col min-w-0 flex-1">
                <span className="text-sm font-medium text-builder-text font-builder truncate">
                    {template.label}
                </span>
                <span className="text-xs text-builder-muted font-builder truncate">
                    {selectedTypeLabel} · {defaults.duration}min
                </span>
            </div>
            <button
                type="button"
                aria-label={`Add ${template.label} to selected day or Day 1`}
                onClick={(event)=>{event.stopPropagation();addTemplateToSelectedDay(template);}}
                onPointerDown={(event)=>event.stopPropagation()}
                onTouchStart={(event)=>event.stopPropagation()}
                onKeyDown={(event)=>event.stopPropagation()}
                className="grid shrink-0 place-items-center rounded-lg p-1 pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-builder-muted hover:text-builder-accent"
            ><Plus className="h-4 w-4" /></button>
            <button
                type="button"
                onClick={(e) => { e.stopPropagation(); e.preventDefault(); openEditor(); }}
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                aria-label={`Edit ${template.label} defaults`}
                className="grid shrink-0 place-items-center rounded-lg p-1 opacity-0 transition-opacity hover:bg-builder-accent/20 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:opacity-100 cursor-pointer"
                title="Edit defaults"
            >
                <Pencil className="w-3.5 h-3.5 text-builder-muted" />
            </button>
        </div>
    );
};

// ─── Draggable Routine Card ─────────────────────────────────────

const RoutineCard: React.FC<{ routine: SavedRoutine }> = ({ routine }) => {
    const deleteRoutine = useBuilderStore((s) => s.deleteRoutine);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
        id: `routine-drag-${routine.id}`,
        data: { routine },
    });

    const style: React.CSSProperties = {
        opacity: isDragging ? 0 : 1,
    };

    return (
        <>
        <div
            ref={setNodeRef}
            style={style}
            {...listeners}
            {...attributes}
            className="group flex select-none items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-4 py-3 transition-colors hover:border-builder-accent/40 hover:bg-white/[0.06] cursor-grab active:cursor-grabbing touch-manipulation [-webkit-touch-callout:none]"
        >
            <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors"
                style={{ backgroundColor: `${routine.color}18`, color: routine.color }}
            >
                <BookOpen className="w-5 h-5" />
            </div>
            <div className="flex flex-col min-w-0 flex-1">
                <span className="text-sm font-medium text-builder-text font-builder truncate">
                    {routine.name}
                </span>
                <span className="text-xs text-builder-muted font-builder truncate">
                    {routine.exercises.length} exercises · {routine.duration}min
                </span>
            </div>
            <button
                type="button"
                aria-label={`Add ${routine.name} to selected day or Day 1`}
                onClick={(event)=>{event.stopPropagation();const state=useBuilderStore.getState();state.addSessionFromRoutine(routine.id,state.selectedDays[0]??'1');}}
                onPointerDown={(event)=>event.stopPropagation()}
                onTouchStart={(event)=>event.stopPropagation()}
                onKeyDown={(event)=>event.stopPropagation()}
                className="grid shrink-0 place-items-center rounded-lg p-1 pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-builder-muted hover:text-builder-accent"
            ><Plus className="h-4 w-4" /></button>
            <button
                type="button"
                onClick={(e) => { e.stopPropagation(); e.preventDefault(); setConfirmDelete(true); }}
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                aria-label={`Delete ${routine.name} routine`}
                className="grid shrink-0 place-items-center rounded-lg p-1 opacity-0 transition-opacity hover:bg-red-500/20 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:opacity-100 cursor-pointer"
            >
                <Trash2 className="w-3.5 h-3.5 text-red-400" />
            </button>
        </div>
        {/* Outside the draggable card so drag keys and pointers never start from the dialog. */}
        <ConfirmDialog
                open={confirmDelete}
                title="Delete routine?"
                description={`Delete ${routine.name} from My Routines. Sessions already on your plan are not changed. This can't be undone.`}
                confirmLabel="Delete routine"
                onConfirm={() => {
                    deleteRoutine(routine.id);
                    setConfirmDelete(false);
                }}
                onClose={() => setConfirmDelete(false)}
            />
        </>
    );
};

const CollapsedTemplateButton: React.FC<{ template: WorkoutTemplate }> = ({ template }) => {
    const getTemplateDefaults = useBuilderStore((s) => s.getTemplateDefaults);
    const defaults = getTemplateDefaults(template);
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
        id: template.id,
        data: { template: { ...template, defaults } },
    });
    const Icon = ICON_MAP[template.icon] || Dumbbell;
    const label = `Add or drag ${template.label} template to selected day or Day 1`;

    return (
        <button
            ref={setNodeRef}
            type="button"
            style={{
                opacity: isDragging ? 0 : 1,
                backgroundColor: `${template.color}14`,
                color: template.color,
            }}
            {...attributes}
            {...listeners}
            aria-label={label}
            onClick={()=>addTemplateToSelectedDay(template)}
            title={label}
            className="grid h-10 w-10 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 select-none place-items-center rounded-lg border border-white/10 transition-colors hover:border-builder-accent/50 hover:bg-white/[0.06] active:cursor-grabbing touch-manipulation [-webkit-touch-callout:none]"
        >
            <Icon className="h-5 w-5" aria-hidden="true" />
        </button>
    );
};

const CollapsedRoutineButton: React.FC<{ routine: SavedRoutine }> = ({ routine }) => {
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
        id: `routine-drag-${routine.id}`,
        data: { routine },
    });
    const label = `Add or drag ${routine.name} routine to selected day or Day 1`;

    return (
        <button
            ref={setNodeRef}
            type="button"
            style={{
                opacity: isDragging ? 0 : 1,
                backgroundColor: `${routine.color}14`,
                color: routine.color,
            }}
            {...attributes}
            {...listeners}
            aria-label={label}
            onClick={()=>{const state=useBuilderStore.getState();state.addSessionFromRoutine(routine.id,state.selectedDays[0]??'1');}}
            title={label}
            className="grid h-10 w-10 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 select-none place-items-center rounded-lg border border-white/10 transition-colors hover:border-builder-accent/50 hover:bg-white/[0.06] active:cursor-grabbing touch-manipulation [-webkit-touch-callout:none]"
        >
            <BookOpen className="h-5 w-5" aria-hidden="true" />
        </button>
    );
};

// ─── Sidebar ────────────────────────────────────────────────────

type BuilderSidebarProps = {
    collapsed?: boolean;
    onCollapsedChange?: (collapsed: boolean) => void;
};

const BuilderSidebar: React.FC<BuilderSidebarProps> = ({
    collapsed,
    onCollapsedChange,
}) => {
    const savedRoutines = useBuilderStore((s) => s.savedRoutines);
    const { templates, loading: templatesLoading, error: templatesError, refresh } = useTemplateLibrary();
    const { user } = useAuth();
    const isLoggedIn = Boolean(user);
    const workoutTemplates = templates.filter((template) => (template.templateKind || 'workout') === 'workout');
    const recoveryTemplates = templates.filter((template) => template.templateKind === 'recovery');
    const [templatesOpen, setTemplatesOpen] = useState(true);
    const [recoveryTemplatesOpen, setRecoveryTemplatesOpen] = useState(true);
    const [routinesOpen, setRoutinesOpen] = useState(true);
    const [internalToolboxCollapsed, setInternalToolboxCollapsed] = useState(false);
    const toolboxCollapsed = collapsed ?? internalToolboxCollapsed;
    const setToolboxCollapsed = useCallback((nextCollapsed: boolean) => {
        if (collapsed === undefined) {
            setInternalToolboxCollapsed(nextCollapsed);
        }
        onCollapsedChange?.(nextCollapsed);
    }, [collapsed, onCollapsedChange]);

    if (toolboxCollapsed && !templatesError) {
        const hasRoutineIcons = savedRoutines.length > 0;

        return (
            <aside className="flex h-full w-14 pointer-coarse:w-16 shrink-0 flex-col overflow-hidden border-r border-white/10 bg-[#080b10]">
                <div className="flex items-center justify-center border-b border-white/10 px-2 py-3">
                    <button
                        type="button"
                        onClick={() => setToolboxCollapsed(false)}
                        aria-expanded={false}
                        className="grid h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-builder-muted transition-colors hover:border-builder-accent/50 hover:bg-white/10 hover:text-builder-text"
                        aria-label="Expand builder toolbox"
                        title="Expand builder toolbox"
                    >
                        <PanelLeftOpen className="h-4 w-4" />
                    </button>
                </div>
                <div className="flex flex-1 flex-col items-center gap-2 overflow-y-auto px-2 py-3">
                    <span className="sr-only">Builder toolbox collapsed</span>
                    {templatesLoading && workoutTemplates.length === 0 && recoveryTemplates.length === 0 ? (
                        <span className="grid h-10 w-10 place-items-center rounded-lg border border-white/10 text-builder-muted/70">
                            <Dumbbell className="h-4 w-4 animate-pulse" aria-hidden="true" />
                        </span>
                    ) : (
                        <>
                            {workoutTemplates.map((template) => (
                                <CollapsedTemplateButton key={template.id} template={template} />
                            ))}

                            {recoveryTemplates.length > 0 ? (
                                <>
                                    <span className="my-1 h-px w-8 bg-white/10" aria-hidden="true" />
                                    {recoveryTemplates.map((template) => (
                                        <CollapsedTemplateButton key={template.id} template={template} />
                                    ))}
                                </>
                            ) : null}
                        </>
                    )}

                    {hasRoutineIcons ? (
                        <>
                            <span className="my-1 h-px w-8 bg-white/10" aria-hidden="true" />
                            {savedRoutines.map((routine) => (
                                <CollapsedRoutineButton key={routine.id} routine={routine} />
                            ))}
                        </>
                    ) : null}
                </div>
            </aside>
        );
    }

    return (
        <>
        {/* Below lg the open toolbox overlays the planner: keep a rail-wide
            spacer so the planner does not jump, and a backdrop to close it. */}
        <div aria-hidden="true" className="h-full w-14 pointer-coarse:w-16 shrink-0 border-r border-white/10 bg-[#080b10] lg:hidden" />
        <button
            type="button"
            aria-label="Close builder toolbox"
            onClick={() => setToolboxCollapsed(true)}
            className="absolute inset-0 z-30 cursor-default bg-black/50 lg:hidden"
        />
        <aside
            aria-label="Builder toolbox"
            className="flex h-full w-[min(300px,85vw)] shrink-0 flex-col overflow-hidden border-r border-white/10 bg-[#080b10] max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:shadow-2xl max-lg:shadow-black/60 lg:w-[280px]"
        >
            <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
                <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-builder-text font-builder">Builder Toolbox</p>
                    <p className="truncate text-[10px] text-builder-muted/70 font-builder">Templates and routines</p>
                </div>
                <button
                    type="button"
                    onClick={() => setToolboxCollapsed(true)}
                    aria-expanded={true}
                    className="grid h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-builder-muted transition-colors hover:border-builder-accent/50 hover:bg-white/10 hover:text-builder-text"
                    aria-label="Collapse builder toolbox"
                    title="Collapse builder toolbox"
                >
                    <PanelLeftClose className="h-4 w-4" />
                </button>
            </div>
            <div className="flex-1 overflow-y-auto">
                {templatesError ? <div role="alert" className="px-4 py-3 text-xs text-amber-300">
                    <p>{templatesError}</p><button type="button" onClick={refresh} className="mt-2 underline">Retry templates</button>
                </div> : null}
                {/* Templates Section */}
                <div className="px-4 pt-4 pb-1">
                    <button
                        onClick={() => setTemplatesOpen(!templatesOpen)}
                        className="flex items-center gap-2 w-full text-left cursor-pointer pointer-coarse:min-h-11"
                    >
                        {templatesOpen ? <ChevronDown className="w-3.5 h-3.5 text-builder-muted" /> : <ChevronRight className="w-3.5 h-3.5 text-builder-muted" />}
                        <h2 className="text-xs font-semibold text-builder-muted uppercase tracking-widest font-builder">
                            Workout Templates
                        </h2>
                    </button>
                    <p className="text-[10px] text-builder-muted/60 mt-0.5 font-builder pl-5">
                        Tap + or drag onto a day
                    </p>
                </div>

                {templatesOpen && (
                    <div className="px-3 py-2 space-y-2">
                        {templatesLoading && workoutTemplates.length === 0 ? (
                            <div className="px-4 py-6 text-center text-xs text-builder-muted/40 font-builder">
                                Loading canonical templates…
                            </div>
                        ) : (
                            workoutTemplates.map((tpl) => (
                                <TemplateCard key={tpl.id} template={tpl} onSaved={refresh} isLoggedIn={isLoggedIn} />
                            ))
                        )}
                    </div>
                )}

                {/* Recovery Templates Section */}
                <div className="mt-2 border-t border-white/10 px-4 pb-1 pt-4">
                    <button
                        onClick={() => setRecoveryTemplatesOpen(!recoveryTemplatesOpen)}
                        className="flex items-center gap-2 w-full text-left cursor-pointer pointer-coarse:min-h-11"
                    >
                        {recoveryTemplatesOpen ? <ChevronDown className="w-3.5 h-3.5 text-builder-muted" /> : <ChevronRight className="w-3.5 h-3.5 text-builder-muted" />}
                        <h2 className="text-xs font-semibold text-builder-muted uppercase tracking-widest font-builder">
                            Recovery Templates
                        </h2>
                    </button>
                    <p className="text-[10px] text-builder-muted/60 mt-0.5 font-builder pl-5">
                        Tap + or drag onto a day
                    </p>
                </div>

                {recoveryTemplatesOpen && (
                    <div className="px-3 py-2 space-y-2">
                        {templatesLoading && recoveryTemplates.length === 0 ? (
                            <div className="px-4 py-6 text-center text-xs text-builder-muted/40 font-builder">
                                Loading canonical templates…
                            </div>
                        ) : recoveryTemplates.length === 0 ? (
                            <div className="px-4 py-6 text-center text-xs text-builder-muted/40 font-builder">
                                No recovery templates available.
                            </div>
                        ) : (
                            recoveryTemplates.map((tpl) => (
                                <TemplateCard key={tpl.id} template={tpl} onSaved={refresh} isLoggedIn={isLoggedIn} />
                            ))
                        )}
                    </div>
                )}

                {/* Saved Routines Section */}
                <div className="mt-2 border-t border-white/10 px-4 pb-1 pt-4">
                    <button
                        onClick={() => setRoutinesOpen(!routinesOpen)}
                        className="flex items-center gap-2 w-full text-left cursor-pointer pointer-coarse:min-h-11"
                    >
                        {routinesOpen ? <ChevronDown className="w-3.5 h-3.5 text-builder-muted" /> : <ChevronRight className="w-3.5 h-3.5 text-builder-muted" />}
                        <h2 className="text-xs font-semibold text-builder-muted uppercase tracking-widest font-builder">
                            My Routines
                        </h2>
                        <span className="text-[10px] text-builder-muted/60 font-builder ml-auto">
                            {savedRoutines.length}
                        </span>
                    </button>
                    <p className="text-[10px] text-builder-muted/60 mt-0.5 font-builder pl-5">
                        Save from session editor
                    </p>
                </div>

                {routinesOpen && (
                    <div className="px-3 py-2 space-y-2">
                        {savedRoutines.length === 0 ? (
                            <div className="px-4 py-6 text-center text-xs text-builder-muted/40 font-builder">
                                <BookOpen className="w-6 h-6 mx-auto mb-2 opacity-40" />
                                Build a session, then choose "Save as Routine" in the session editor
                            </div>
                        ) : (
                            savedRoutines.map((r) => (
                                <RoutineCard key={r.id} routine={r} />
                            ))
                        )}
                    </div>
                )}
            </div>
        </aside>
        </>
    );
};

export default BuilderSidebar;
