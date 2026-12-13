import {
  buildSessionSnapshotFromCompiledSession,
  type SessionSnapshot,
} from "./snapshots.ts";
import { getSessionTypeMetaFromLabel } from "./sessionTypes.ts";
import type { TemplateLibraryItem } from "./types.ts";

interface SystemTemplateSeed {
  templateId: string;
  templateVersionId: string;
  name: string;
  description: string;
  sessionTypeLabel: string;
  defaultDurationMinutes: number;
  defaultPhase: string;
  iconKey: string;
  accentColor: string;
  tags: string[];
  notes: string;
  protocolSteps?: string[];
}

const SYSTEM_TEMPLATE_SEEDS: SystemTemplateSeed[] = [
  {
    templateId: "11111111-1111-4111-8111-111111111111",
    templateVersionId: "11111111-1111-4111-8111-111111111112",
    name: "Strength",
    description: "General full-body strength session template.",
    sessionTypeLabel: "Strength: Full Body",
    defaultDurationMinutes: 60,
    defaultPhase: "Base",
    iconKey: "Dumbbell",
    accentColor: "#EF4444",
    tags: ["strength", "full body"],
    notes: "",
  },
  {
    templateId: "11111111-1111-4111-8111-111111111121",
    templateVersionId: "11111111-1111-4111-8111-111111111122",
    name: "Run",
    description: "General running session template.",
    sessionTypeLabel: "Cardio: Easy Run",
    defaultDurationMinutes: 45,
    defaultPhase: "Base",
    iconKey: "Footprints",
    accentColor: "#22C55E",
    tags: ["run", "cardio"],
    notes: "",
    protocolSteps: ["Easy Run: 45 min :Z2 — Conversational pace."],
  },
  {
    templateId: "11111111-1111-4111-8111-111111111131",
    templateVersionId: "11111111-1111-4111-8111-111111111132",
    name: "Bike",
    description: "General cycling session template.",
    sessionTypeLabel: "Cardio: Bike",
    defaultDurationMinutes: 60,
    defaultPhase: "Base",
    iconKey: "Bike",
    accentColor: "#F59E0B",
    tags: ["bike", "cardio"],
    notes: "",
    protocolSteps: ["Bike: 60 min @ Z2 — Smooth aerobic pace."],
  },
  {
    templateId: "11111111-1111-4111-8111-111111111141",
    templateVersionId: "11111111-1111-4111-8111-111111111142",
    name: "Swim",
    description: "General swim session template.",
    sessionTypeLabel: "Cardio: Swim",
    defaultDurationMinutes: 45,
    defaultPhase: "Base",
    iconKey: "Waves",
    accentColor: "#06B6D4",
    tags: ["swim", "cardio"],
    notes: "",
    protocolSteps: ["Swim: 45 min @ easy effort."],
  },
  {
    templateId: "22222222-2222-4222-8222-222222222211",
    templateVersionId: "22222222-2222-4222-8222-222222222212",
    name: "Mobility Reset",
    description: "10–20 min hips, ankles, t-spine, and shoulders.",
    sessionTypeLabel: "Recovery: Mobility",
    defaultDurationMinutes: 15,
    defaultPhase: "Recovery",
    iconKey: "Waves",
    accentColor: "#8B5CF6",
    tags: ["hips", "ankles", "t-spine", "shoulders"],
    notes: "",
    protocolSteps: [
      "Warmup: 5 min easy movement",
      "Work: 10 min mobility flow",
    ],
  },
  {
    templateId: "22222222-2222-4222-8222-222222222221",
    templateVersionId: "22222222-2222-4222-8222-222222222222",
    name: "Prehab / Activation",
    description: "10–15 min band work, glutes, core, rotator cuff, foot/ankle.",
    sessionTypeLabel: "Recovery: Activation",
    defaultDurationMinutes: 15,
    defaultPhase: "Recovery",
    iconKey: "Dumbbell",
    accentColor: "#A855F7",
    tags: ["band work", "glutes", "core", "rotator cuff", "foot", "ankle"],
    notes: "",
    protocolSteps: [
      "Warmup: 3 min easy prep",
      "Work: 12 min activation circuit",
    ],
  },
  {
    templateId: "22222222-2222-4222-8222-222222222231",
    templateVersionId: "22222222-2222-4222-8222-222222222232",
    name: "Active Recovery",
    description: "20–40 min walk, easy spin, row, or very easy jog.",
    sessionTypeLabel: "Recovery: Active",
    defaultDurationMinutes: 30,
    defaultPhase: "Recovery",
    iconKey: "Footprints",
    accentColor: "#7C3AED",
    tags: ["walk", "spin", "row", "easy jog"],
    notes: "",
    protocolSteps: [
      "Work: 30 min @ Z1 — Keep the effort conversational and restorative.",
    ],
  },
  {
    templateId: "22222222-2222-4222-8222-222222222241",
    templateVersionId: "22222222-2222-4222-8222-222222222242",
    name: "Breathwork / Downshift",
    description: "5–10 min parasympathetic reset, cooldown, or pre-sleep downshift.",
    sessionTypeLabel: "Recovery: Breathwork",
    defaultDurationMinutes: 10,
    defaultPhase: "Recovery",
    iconKey: "Wind",
    accentColor: "#9333EA",
    tags: ["parasympathetic", "cooldown", "sleep"],
    notes: "",
    protocolSteps: [
      "Work: 10 min nasal breathing / downshift work.",
    ],
  },
  {
    templateId: "22222222-2222-4222-8222-222222222251",
    templateVersionId: "22222222-2222-4222-8222-222222222252",
    name: "Sauna / Heat",
    description: "10–20 min simple timer-based heat exposure.",
    sessionTypeLabel: "Recovery: Heat",
    defaultDurationMinutes: 15,
    defaultPhase: "Recovery",
    iconKey: "BookOpen",
    accentColor: "#C084FC",
    tags: ["sauna", "heat"],
    notes: "",
    protocolSteps: [
      "Work: 15 min heat exposure",
      "Cooldown: 5 min easy recovery",
    ],
  },
  {
    templateId: "22222222-2222-4222-8222-222222222261",
    templateVersionId: "22222222-2222-4222-8222-222222222262",
    name: "Compression / Elevation",
    description: "15–30 min legs up, boots, or passive recovery.",
    sessionTypeLabel: "Recovery: Compression",
    defaultDurationMinutes: 20,
    defaultPhase: "Recovery",
    iconKey: "BookOpen",
    accentColor: "#6D28D9",
    tags: ["legs up", "boots", "passive recovery"],
    notes: "",
    protocolSteps: [
      "Work: 20 min compression / elevation",
    ],
  },
  {
    templateId: "22222222-2222-4222-8222-222222222271",
    templateVersionId: "22222222-2222-4222-8222-222222222272",
    name: "Massage / Soft Tissue",
    description: "10–30 min massage gun, lacrosse ball, foam roll, or manual therapy.",
    sessionTypeLabel: "Recovery: Soft Tissue",
    defaultDurationMinutes: 20,
    defaultPhase: "Recovery",
    iconKey: "BookOpen",
    accentColor: "#7E22CE",
    tags: ["massage gun", "lacrosse ball", "foam roll", "manual therapy"],
    notes: "",
    protocolSteps: [
      "Work: 20 min soft tissue work",
    ],
  },
];

function buildSeedSnapshot(seed: SystemTemplateSeed): SessionSnapshot {
  const sessionTypeMeta = getSessionTypeMetaFromLabel(seed.sessionTypeLabel);
  return buildSessionSnapshotFromCompiledSession({
    session: {
      type: seed.sessionTypeLabel,
      phase: seed.defaultPhase,
      duration: seed.defaultDurationMinutes,
      exercise: seed.name,
      notes: seed.notes,
      sessionTypeKey: sessionTypeMeta.key,
      sessionTypeLabel: sessionTypeMeta.label,
      sourceTemplateId: seed.templateId,
      sourceTemplateVersionId: seed.templateVersionId,
      sourceTemplateOrigin: "system",
      isDetached: false,
    },
    stepRows: (seed.protocolSteps ?? []).map((description, index) => ({
      stepOrder: index,
      stepType: index === 0 ? "warmup" : "active",
      durationType: "open",
      durationValue: null,
      targetType: "open",
      targetValue: null,
      repeatCount: null,
      repeatGroup: null,
      description,
      notes: "",
    })),
    tags: seed.tags,
    iconKey: seed.iconKey,
    accentColor: seed.accentColor,
    templateKind: sessionTypeMeta.templateKind,
  });
}

export function getBundledSystemTemplateLibraryItems(): TemplateLibraryItem[] {
  return SYSTEM_TEMPLATE_SEEDS.map((seed) => {
    const sessionTypeMeta = getSessionTypeMetaFromLabel(seed.sessionTypeLabel);
    return {
      templateId: seed.templateId,
      templateVersionId: seed.templateVersionId,
      origin: "system",
      lifecycleState: "active",
      visibilityState: "visible",
      isPinned: false,
      templateKind: sessionTypeMeta.templateKind,
      genericWorkoutType: sessionTypeMeta.genericWorkoutType,
      templateType: sessionTypeMeta.templateType,
      contentType: sessionTypeMeta.contentType,
      contentSubtype: sessionTypeMeta.contentSubtype,
      sessionTypeKey: sessionTypeMeta.key,
      sessionTypeLabel: sessionTypeMeta.label,
      name: seed.name,
      description: seed.description,
      defaultPhase: seed.defaultPhase,
      defaultDurationMinutes: seed.defaultDurationMinutes,
      tags: [...seed.tags],
      iconKey: seed.iconKey,
      accentColor: seed.accentColor,
      sessionSnapshot: buildSeedSnapshot(seed),
    };
  });
}

export const BUNDLED_SYSTEM_TEMPLATE_SEEDS = SYSTEM_TEMPLATE_SEEDS;
