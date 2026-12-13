import { ApiError } from './errors.js';
import type { SyncCommand } from './protocol.js';

const choices = {
  equipment: [
    'Barbell',
    'Dumbbell',
    'Cable',
    'Selectorized Machine',
    'Plate-Loaded Machine',
    'Bodyweight',
    'Kettlebell',
    'Smith Machine',
    'Sandbag',
    'Medicine Ball',
    'Trap Bar',
    'EZ Bar',
    'Bands',
    'Cardio Machine',
    'Plate',
    'Suspension',
    'Other',
  ],
  muscles: [
    'Chest',
    'Lats',
    'Upper Back',
    'Lower Back',
    'Front Delts',
    'Side Delts',
    'Rear Delts',
    'Biceps',
    'Triceps',
    'Forearms',
    'Abs',
    'Obliques',
    'Quads',
    'Hamstrings',
    'Glutes',
    'Calves',
    'Shins',
    'Neck',
    'Traps',
    'Abductors',
    'Adductors',
    'Full Body',
    'Cardio',
  ],
  variations: [
    'Base',
    'Incline',
    'Decline',
    'Romanian',
    'Bulgarian Split',
    'Deficit',
    'Pause',
    'Tempo',
    'Sumo',
    'Conventional',
    'Front',
    'Goblet',
    'Zercher',
    'Close-Grip',
    'Wide-Grip',
    'Neutral-Grip',
    'Reverse-Grip',
    'Box',
    'Pin',
    'Spoto',
    'Snatch-Grip',
    'Clean-Grip',
    'Assisted',
    'Weighted',
    'Single-Arm',
    'Single-Leg',
  ],
  positions: [
    'Seated',
    'Standing',
    'Lying',
    'Kneeling',
    'Half-Kneeling',
    'Chest-Supported',
    'Prone',
    'Supine',
  ],
  movementPatterns: [
    'Horizontal Push',
    'Vertical Push',
    'Horizontal Pull',
    'Vertical Pull',
    'Squat',
    'Hinge',
    'Lunge',
    'Carry',
    'Isolation',
    'Core',
    'Locomotion',
  ],
  planes: ['Sagittal', 'Frontal', 'Transverse', 'Multi-Planar'],
  metrics: ['weight', 'reps', 'time', 'distance', 'calories'],
} as const;

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const textFields = [
  'slug',
  'canonical_name',
  'equipment',
  'primary_muscle',
  'movement_pattern',
  'plane_of_motion',
  'laterality',
] as const;
const optional = ['variation', 'position', 'grip'] as const;
const listFields = ['logged_metrics', 'secondary_muscles'] as const;
export function validateCustomExerciseCommand(command: SyncCommand): void {
  if (
    command.payload_version !== 1 ||
    command.entity_type !== 'custom_exercise' ||
    ![
      'create_custom_exercise',
      'update_custom_exercise',
      'delete_custom_exercise',
    ].includes(command.command)
  )
    fail();
  const payload = command.payload;
  if (
    typeof payload.id !== 'string' ||
    !uuid.test(payload.id) ||
    payload.id !== command.entity_id
  )
    fail();
  if (command.command === 'delete_custom_exercise') {
    if (Object.keys(payload).length !== 1) fail();
    return;
  }
  const allowed: ReadonlySet<string> = new Set([
    'id',
    ...textFields,
    ...optional,
    ...listFields,
  ]);
  if (Object.keys(payload).some((key) => !allowed.has(key))) fail();
  for (const field of textFields) {
    if (typeof payload[field] !== 'string' || payload[field].length > 4096)
      fail();
  }
  for (const field of optional) {
    if (
      payload[field] != null &&
      (typeof payload[field] !== 'string' || payload[field].length > 4096)
    )
      fail();
  }
  for (const field of listFields) {
    const values = payload[field];
    if (
      !Array.isArray(values) ||
      values.length > 64 ||
      values.some((value) => typeof value !== 'string')
    )
      fail();
  }
  if (
    !(payload.canonical_name as string).trim() ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(payload.slug as string)
  )
    fail();
  member(payload.equipment, choices.equipment);
  member(payload.primary_muscle, choices.muscles);
  member(payload.movement_pattern, choices.movementPatterns);
  member(payload.plane_of_motion, choices.planes);
  member(payload.laterality, ['Bilateral', 'Unilateral']);
  if (payload.variation != null) member(payload.variation, choices.variations);
  if (payload.position != null) member(payload.position, choices.positions);
  if (payload.grip != null)
    member(payload.grip, ['Neutral', 'Overhand', 'Underhand', 'Mixed']);
  const metrics = payload.logged_metrics as string[];
  if (metrics.length === 0) fail();
  for (const value of metrics) member(value, choices.metrics);
  for (const value of payload.secondary_muscles as string[]) {
    member(value, choices.muscles);
    if (value === payload.primary_muscle) fail();
  }
}
function member(value: unknown, options: readonly string[]): void {
  if (typeof value !== 'string' || !options.includes(value)) fail();
}
function fail(): never {
  throw new ApiError(
    400,
    'invalid_batch',
    'permanent_request',
    'The private custom exercise command is malformed.',
  );
}
