import test from "node:test";
import assert from "node:assert/strict";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

const { useBuilderStore } = await import("../../builder/store.ts");
const {
  buildSessionFromTemplate,
  getEditableSessionTypeLabelsForTemplate,
} = await import("../../builder/templateDefaults.ts");
const {
  buildSessionSnapshotFromTemplateVersion,
} = await import("../../lib/templates/snapshots.ts");
const {
  isSessionTypeLabelCompatible,
} = await import("../../lib/templates/sessionTypes.ts");
import type { WorkoutTemplate } from "../../builder/types.ts";

const RECOVERY_TEMPLATE_ID = "33333333-3333-4333-8333-333333333331";
const RECOVERY_TEMPLATE_VERSION_ID = "33333333-3333-4333-8333-333333333332";
const STRENGTH_TEMPLATE_ID = "44444444-4444-4444-8444-444444444441";
const STRENGTH_TEMPLATE_VERSION_ID = "44444444-4444-4444-8444-444444444442";

function buildRecoveryTemplate(): WorkoutTemplate {
  const sessionSnapshot = buildSessionSnapshotFromTemplateVersion({
    templateId: RECOVERY_TEMPLATE_ID,
    templateVersionId: RECOVERY_TEMPLATE_VERSION_ID,
    templateOrigin: "system",
    templateKind: "recovery",
    sessionTypeKey: "recovery.mobility",
    sessionTypeLabel: "Recovery: Mobility",
    contentType: "protocol_v1",
    contentSubtype: "mobility",
    name: "Mobility Reset",
    description: "10–20 min hips, ankles, t-spine, and shoulders.",
    defaultDurationMinutes: 15,
    defaultPhase: "Recovery",
    tags: ["mobility"],
    iconKey: "Waves",
    accentColor: "#8B5CF6",
    content: {
      steps: [
        {
          id: "step-0",
          stepOrder: 0,
          stepType: "warmup",
          durationType: "open",
          durationValue: null,
          distanceUnit: null,
          targetType: "open",
          targetValue: null,
          repeatCount: null,
          repeatGroup: null,
          description: "Warmup: 5 min easy movement",
          notes: "",
        },
        {
          id: "step-1",
          stepOrder: 1,
          stepType: "active",
          durationType: "open",
          durationValue: null,
          distanceUnit: null,
          targetType: "open",
          targetValue: null,
          repeatCount: null,
          repeatGroup: null,
          description: "Work: 10 min mobility flow",
          notes: "",
        },
      ],
    },
  });

  return {
    id: `template:${RECOVERY_TEMPLATE_ID}:${RECOVERY_TEMPLATE_VERSION_ID}`,
    label: "Mobility Reset",
    icon: "Waves",
    color: "#8B5CF6",
    description: "10–20 min hips, ankles, t-spine, and shoulders.",
    templateKind: "recovery",
    genericWorkoutType: "mobility",
    templateType: "mobility",
    origin: "system",
    lifecycleState: "active",
    visibilityState: "visible",
    isPinned: false,
    templateId: RECOVERY_TEMPLATE_ID,
    templateVersionId: RECOVERY_TEMPLATE_VERSION_ID,
    sessionSnapshot,
    contentType: "protocol_v1",
    contentSubtype: "mobility",
    canEditDefaults: true,
    defaults: {
      genericWorkoutType: "mobility",
      type: "Recovery: Mobility",
      phase: "Recovery",
      duration: 15,
      exercise: "Mobility Reset",
      protocol: "Warmup: 5 min easy movement\nWork: 10 min mobility flow",
      notes: "10–20 min hips, ankles, t-spine, and shoulders.",
      sessionTypeKey: "recovery.mobility",
      sessionTypeLabel: "Recovery: Mobility",
      sourceTemplateId: RECOVERY_TEMPLATE_ID,
      sourceTemplateVersionId: RECOVERY_TEMPLATE_VERSION_ID,
      sourceTemplateOrigin: "system",
      sessionSnapshot,
      isDetached: false,
    },
  };
}

function buildStrengthTemplate(): WorkoutTemplate {
  const sessionSnapshot = buildSessionSnapshotFromTemplateVersion({
    templateId: STRENGTH_TEMPLATE_ID,
    templateVersionId: STRENGTH_TEMPLATE_VERSION_ID,
    templateOrigin: "system",
    templateKind: "workout",
    sessionTypeKey: "strength.full_body",
    sessionTypeLabel: "Strength: Full Body",
    contentType: "strength_v1",
    contentSubtype: "full_body",
    name: "Strength",
    description: "General full-body strength session template.",
    defaultDurationMinutes: 60,
    defaultPhase: "Base",
    tags: ["strength", "full body"],
    iconKey: "Dumbbell",
    accentColor: "#EF4444",
    content: {
      blocks: [{
        id: "main",
        orderIndex: 0,
        label: "Main Block",
        exercises: [],
      }],
    },
  });

  return {
    id: `template:${STRENGTH_TEMPLATE_ID}:${STRENGTH_TEMPLATE_VERSION_ID}`,
    label: "Strength",
    icon: "Dumbbell",
    color: "#EF4444",
    description: "General full-body strength session template.",
    templateKind: "workout",
    genericWorkoutType: "strength",
    templateType: "strength",
    origin: "system",
    lifecycleState: "active",
    visibilityState: "visible",
    isPinned: false,
    templateId: STRENGTH_TEMPLATE_ID,
    templateVersionId: STRENGTH_TEMPLATE_VERSION_ID,
    sessionSnapshot,
    contentType: "strength_v1",
    contentSubtype: "full_body",
    canEditDefaults: true,
    defaults: {
      genericWorkoutType: "strength",
      type: "Strength: Full Body",
      phase: "Base",
      duration: 60,
      exercise: "Strength",
      protocol: "",
      notes: "General full-body strength session template.",
      sessionTypeKey: "strength.full_body",
      sessionTypeLabel: "Strength: Full Body",
      sourceTemplateId: STRENGTH_TEMPLATE_ID,
      sourceTemplateVersionId: STRENGTH_TEMPLATE_VERSION_ID,
      sourceTemplateOrigin: "system",
      sessionSnapshot,
      isDetached: false,
    },
  };
}

test.afterEach(() => {
  useBuilderStore.getState().reset();
});

test("canonical template defaults stay populated and merge compatible local overrides", () => {
  const recoveryTemplate = buildRecoveryTemplate();

  useBuilderStore.setState({
    templateOverrides: {
      [recoveryTemplate.id]: {
        type: "Recovery: Breathwork",
        duration: 20,
      },
    },
  });

  const defaults = useBuilderStore.getState().getTemplateDefaults(recoveryTemplate);
  assert.equal(defaults.type, "Recovery: Breathwork");
  assert.equal(defaults.sessionTypeLabel, "Recovery: Breathwork");
  assert.equal(defaults.sessionTypeKey, "recovery.breathwork");
  assert.equal(defaults.genericWorkoutType, "mobility");
  assert.equal(defaults.duration, 20);
  assert.equal(defaults.exercise, "Mobility Reset");
  assert.match(defaults.protocol || "", /Warmup: 5 min easy movement/);
});

test("label-only local template overrides resolve to the correct template family", () => {
  const recoveryTemplate = buildRecoveryTemplate();

  useBuilderStore.setState({
    templateOverrides: {
      [recoveryTemplate.id]: {
        sessionTypeLabel: "Recovery: Breathwork",
        duration: 20,
      },
    },
  });

  const defaults = useBuilderStore.getState().getTemplateDefaults(recoveryTemplate);
  assert.equal(defaults.type, "Recovery: Breathwork");
  assert.equal(defaults.sessionTypeLabel, "Recovery: Breathwork");
  assert.equal(defaults.sessionTypeKey, "recovery.breathwork");
  assert.equal(defaults.genericWorkoutType, "mobility");
  assert.equal(defaults.duration, 20);
});

test("incompatible stored template overrides fall back to the template family default", () => {
  const recoveryTemplate = buildRecoveryTemplate();

  useBuilderStore.setState({
    templateOverrides: {
      [recoveryTemplate.id]: {
        type: "Strength: Push",
      },
    },
  });

  const defaults = useBuilderStore.getState().getTemplateDefaults(recoveryTemplate);
  assert.equal(defaults.type, "Recovery: Mobility");
  assert.equal(defaults.sessionTypeLabel, "Recovery: Mobility");
  assert.equal(defaults.sessionTypeKey, "recovery.mobility");
});

test("dragging the canonical strength template creates a lift-capable strength session", () => {
  const session = buildSessionFromTemplate(buildStrengthTemplate(), "1");

  assert.equal(session.type, "strength");
  assert.equal(session.sessionTypeKey, "strength.full_body");
  assert.equal(session.exercise, "Strength");
  assert.equal(session.protocol, "");
  assert.ok(session.sessionSnapshot);
  assert.equal(session.sessionSnapshot.contentType, "strength_v1");

  if (session.sessionSnapshot.contentType !== "strength_v1") {
    throw new Error("Expected a strength session snapshot.");
  }

  assert.equal(session.sessionSnapshot.content.blocks[0]?.exercises.length, 0);
});

test("template generic workout type overrides drive the created session type without changing structure", () => {
  const recoveryTemplate = buildRecoveryTemplate();

  useBuilderStore.setState({
    templateOverrides: {
      [recoveryTemplate.id]: {
        genericWorkoutType: "run",
      },
    },
  });

  const defaults = useBuilderStore.getState().getTemplateDefaults(recoveryTemplate);
  const session = buildSessionFromTemplate({
    ...recoveryTemplate,
    defaults,
    genericWorkoutType: defaults.genericWorkoutType,
  }, "2");

  assert.equal(defaults.genericWorkoutType, "run");
  assert.equal(session.type, "run");
  assert.equal(session.sessionTypeLabel, "Recovery: Mobility");
  assert.equal(session.sessionTypeKey, "recovery.mobility");
  assert.equal(session.workoutFormat, "mobility");
});

test("editable template type options stay within the template family", () => {
  const recoveryOptions = getEditableSessionTypeLabelsForTemplate(buildRecoveryTemplate());
  const strengthOptions = getEditableSessionTypeLabelsForTemplate(buildStrengthTemplate());

  assert.ok(recoveryOptions.includes("Recovery: Breathwork"));
  assert.ok(!recoveryOptions.includes("Strength: Push"));
  assert.ok(strengthOptions.includes("Strength: Push"));
  assert.ok(!strengthOptions.includes("Cardio: Easy Run"));
});

test("template edit compatibility allows same-family relabels and rejects cross-family changes", () => {
  assert.equal(
    isSessionTypeLabelCompatible({
      templateKind: "recovery",
      contentType: "protocol_v1",
      sessionTypeLabel: "Recovery: Breathwork",
    }),
    true,
  );
  assert.equal(
    isSessionTypeLabelCompatible({
      templateKind: "recovery",
      contentType: "protocol_v1",
      sessionTypeLabel: "Strength: Push",
    }),
    false,
  );
  assert.equal(
    isSessionTypeLabelCompatible({
      templateKind: "workout",
      contentType: "strength_v1",
      sessionTypeLabel: "Strength: Push",
    }),
    true,
  );
  assert.equal(
    isSessionTypeLabelCompatible({
      templateKind: "workout",
      contentType: "strength_v1",
      sessionTypeLabel: "Cardio: Easy Run",
    }),
    false,
  );
});
