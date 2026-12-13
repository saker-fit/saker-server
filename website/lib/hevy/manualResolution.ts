import type { ExerciseCandidate } from './types.ts';

interface HevyPreferredCandidate {
  id?: string;
  canonical_name: string;
  variation: string;
  equipment: string;
}

export const CURATED_HEVY_DISAMBIGUATIONS: Record<string, HevyPreferredCandidate> = {
  'Air Bike': {
    id: 'c7b6a639-544d-4053-ac35-05750db69f6b',
    canonical_name: 'Assault Bike',
    variation: 'Base',
    equipment: 'Cardio Machine',
  },
  'Bench Press (Barbell)': {
    id: 'bfa1261d-adbd-41aa-8dbe-93c5e012e57d',
    canonical_name: 'Bench Press',
    variation: 'Base',
    equipment: 'Barbell',
  },
  'Bench Press (Cable)': {
    id: 'bb74fbad-04ed-5e77-bf9c-2b09bc1985e4',
    canonical_name: 'Bench Press',
    variation: 'Base',
    equipment: 'Cable',
  },
  'Bench Press (Dumbbell)': {
    id: 'e8419ecc-7f67-43ed-b6b6-d6ac0a1a1133',
    canonical_name: 'Bench Press',
    variation: 'Base',
    equipment: 'Dumbbell',
  },
  'Bench Press (Smith Machine)': {
    id: 'c18fea25-f24b-4623-8913-afc82befe250',
    canonical_name: 'Bench Press',
    variation: 'Base',
    equipment: 'Smith Machine',
  },
  'Chest Dip': {
    id: '410af4e9-5041-46e2-8385-188b9d4d035e',
    canonical_name: 'Dip',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Chest Press (Machine)': {
    id: 'a0217bec-9b66-4168-ac67-32bed2ccebfc',
    canonical_name: 'Chest Press',
    variation: 'Base',
    equipment: 'Selectorized Machine',
  },
  'Chin Up': {
    id: 'be28436c-bfb8-4782-a4a5-b4b8a1d6e2ac',
    canonical_name: 'Chin Up',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  Crunch: {
    id: '4b96f421-2d64-577c-9bab-50bc96ee71e1',
    canonical_name: 'Crunch',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  Cycling: {
    id: '9998ef74-b682-4527-a0b0-23f6885225a2',
    canonical_name: 'Stationary Bike',
    variation: 'Base',
    equipment: 'Cardio Machine',
  },
  'Deadlift (Barbell)': {
    id: 'cd16ec09-cd00-455b-a700-4bd8d73c06e4',
    canonical_name: 'Deadlift',
    variation: 'Conventional',
    equipment: 'Barbell',
  },
  'Decline Crunch': {
    id: '2cb26eef-7ed6-5c7f-93af-2ef8f35ab4e3',
    canonical_name: 'Crunch',
    variation: 'Decline',
    equipment: 'Bodyweight',
  },
  'Dumbbell Row': {
    id: '62753a40-ef94-42f8-8020-3717997087d9',
    canonical_name: 'Dumbbell Row',
    variation: 'Base',
    equipment: 'Dumbbell',
  },
  'Farmers Walk': {
    id: '9d04b17b-1c43-4724-9840-a2b432b4abe3',
    canonical_name: 'Farmer Carry',
    variation: 'Base',
    equipment: 'Dumbbell',
  },
  'Front Squat': {
    id: '0b4d1f15-6db2-4873-a89e-7bfd1af1e5fb',
    canonical_name: 'Squat',
    variation: 'Front',
    equipment: 'Barbell',
  },
  'Goblet Squat': {
    id: '3eccf672-37b7-4015-aa9b-492f9c449e27',
    canonical_name: 'Squat',
    variation: 'Goblet',
    equipment: 'Dumbbell',
  },
  'High Knees': {
    id: '0520ef73-c351-5752-9935-d513a509e5af',
    canonical_name: 'High Knees',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Incline Chest Press (Machine)': {
    id: '464b4144-6af6-4d4f-b25c-638aaa6d2cf1',
    canonical_name: 'Chest Press',
    variation: 'Incline',
    equipment: 'Selectorized Machine',
  },
  'Kettlebell Goblet Squat': {
    id: 'db431c41-f650-4fff-95bd-8e3f2f1c1f56',
    canonical_name: 'Kettlebell Goblet Squat',
    variation: 'Goblet',
    equipment: 'Kettlebell',
  },
  'Kettlebell Swing': {
    id: 'b970c602-fe11-4141-ac54-1e80eedc911a',
    canonical_name: 'Kettlebell Swing',
    variation: 'Base',
    equipment: 'Kettlebell',
  },
  'Lateral Raise (Dumbbell)': {
    id: '42b8af2c-e47d-423b-a94f-bb9ec8f8cc83',
    canonical_name: 'Lateral Raise',
    variation: 'Base',
    equipment: 'Dumbbell',
  },
  'Lat Pulldown (Cable)': {
    id: '82011839-d214-48b4-b7ef-34e0960adb86',
    canonical_name: 'Lat Pulldown',
    variation: 'Base',
    equipment: 'Cable',
  },
  'Lying Neck Curls': {
    id: 'be2b6702-bb68-552e-b583-586d8c07e9f8',
    canonical_name: 'Lying Neck Curls',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Lying Neck Extension': {
    id: 'c717100e-5963-58a1-8aa0-82ebe6e264c9',
    canonical_name: 'Lying Neck Extension',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Overhead Press (Barbell)': {
    id: 'cc105bc0-fe5a-4ee6-b834-b1b2459210ff',
    canonical_name: 'Overhead Press',
    variation: 'Base',
    equipment: 'Barbell',
  },
  'Overhead Press (Dumbbell)': {
    id: '135ab1ae-cab3-4921-824a-8f3dfd36e438',
    canonical_name: 'Overhead Press',
    variation: 'Base',
    equipment: 'Dumbbell',
  },
  'Pull Up': {
    id: '521175d4-593b-431c-aeb7-6db517de61a6',
    canonical_name: 'Pull Up',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Push Up': {
    id: 'a9b39a14-1c6e-490f-bc51-215d1b03f87e',
    canonical_name: 'Push Up',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Romanian Deadlift (Dumbbell)': {
    id: 'f893ff6d-ea04-4935-936f-986d3af373c1',
    canonical_name: 'Romanian Deadlift',
    variation: 'Base',
    equipment: 'Dumbbell',
  },
  Running: {
    id: 'c2ebe7e4-91bb-4352-9622-9c91306f50dd',
    canonical_name: 'Treadmill Run',
    variation: 'Base',
    equipment: 'Cardio Machine',
  },
  'Side Bend': {
    id: '3859f74f-71c3-506e-8c12-6d91a33f18f8',
    canonical_name: 'Side Bend',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Sit Up': {
    id: '49d96d1d-def1-53ca-b54d-1e695ec70a07',
    canonical_name: 'Sit Up',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Sled Push': {
    id: '42eabd7c-cea6-4689-814b-131dd553c45e',
    canonical_name: 'Sled Push',
    variation: 'Base',
    equipment: 'Other',
  },
  'Single Leg Hip Thrust': {
    id: '541131b0-34a7-50a9-b83e-763d18fa516f',
    canonical_name: 'Hip Thrust',
    variation: 'Single Leg',
    equipment: 'Bodyweight',
  },
  'Single Leg Standing Calf Raise': {
    id: 'dd4f8d39-a084-5ad5-a89b-2b60079a1378',
    canonical_name: 'Standing Calf Raise',
    variation: 'Single Leg',
    equipment: 'Bodyweight',
  },
  'Squat (Barbell)': {
    id: 'a76e0c97-1241-466d-bab3-bb1a9c165211',
    canonical_name: 'Back Squat',
    variation: 'Base',
    equipment: 'Barbell',
  },
  'Squat (Dumbbell)': {
    id: '94a8d10c-53e9-55e6-94c4-939c878e88c6',
    canonical_name: 'Squat',
    variation: 'Base',
    equipment: 'Dumbbell',
  },
  'Standing Calf Raise': {
    id: '29f65c98-6746-5013-991c-a73ba9f28e63',
    canonical_name: 'Standing Calf Raise',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  Stretching: {
    id: '51724dc1-272a-5f42-9635-9c899b5be1f1',
    canonical_name: 'Stretching',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Sumo Deadlift': {
    id: 'b4b1951a-908e-4df0-b5f4-1e0ec599c1a5',
    canonical_name: 'Deadlift',
    variation: 'Sumo',
    equipment: 'Barbell',
  },
  'Triceps Dip': {
    id: '410af4e9-5041-46e2-8385-188b9d4d035e',
    canonical_name: 'Dip',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Triceps Pushdown': {
    id: 'b1384b6a-5230-42bf-8d23-a7aea30287ab',
    canonical_name: 'Tricep Pushdown',
    variation: 'Base',
    equipment: 'Cable',
  },
  'Walking Lunge': {
    id: 'e5868450-f545-518d-864f-1bc51d20d0cd',
    canonical_name: 'Walking Lunge',
    variation: 'Base',
    equipment: 'Bodyweight',
  },
  'Wall Ball': {
    id: 'a3014af6-d971-4213-93e0-ecdba1e44c0f',
    canonical_name: 'Wall Ball',
    variation: 'Base',
    equipment: 'Medicine Ball',
  },
};

export function findCuratedHevyCandidate(
  title: string,
  candidates: ExerciseCandidate[],
): ExerciseCandidate | null {
  const preferred = CURATED_HEVY_DISAMBIGUATIONS[title];
  if (!preferred) {
    return null;
  }

  if (preferred.id) {
    return candidates.find((candidate) => candidate.id === preferred.id) ?? null;
  }

  const matches = candidates.filter(
    (candidate) =>
      candidate.canonical_name === preferred.canonical_name &&
      (candidate.variation ?? 'Base') === preferred.variation &&
      candidate.equipment === preferred.equipment,
  );

  return matches.length === 1 ? matches[0] : null;
}
