import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildApprovedExerciseCatalog,
  buildApprovedExercisePromptList,
  findUniqueStructuredOfficialExerciseMatch,
  formatExerciseCombinedDisplayLabel,
  formatExerciseDisplayLabel,
  formatExerciseDeterministicLabel,
  formatExerciseEquipmentLabel,
  formatStableExerciseProtocolLabel,
  resolveApprovedExerciseName,
  searchApprovedExerciseOptions,
} from '../../lib/exercises/approvedCatalog.ts';

test('deterministic exercise labels use stable ordered parts', () => {
  assert.equal(
    formatExerciseDeterministicLabel({
      canonical_name: 'Bench Press',
      variation: 'Base',
      position: '',
      grip: null,
      equipment: 'Barbell',
    }),
    'Bench Press — Base — Barbell',
  );
});

test('display exercise labels use clean mobile-style formatting rules', () => {
  assert.equal(
    formatExerciseDisplayLabel({
      canonical_name: 'Bench Press',
      variation: 'Base',
      position: 'Supine',
      grip: 'Neutral',
      equipment: 'Dumbbell',
    }),
    'Bench Press',
  );
  assert.equal(formatExerciseEquipmentLabel({
    canonical_name: 'Bench Press',
    variation: 'Base',
    position: 'Supine',
    grip: 'Neutral',
    equipment: 'Dumbbell',
  }), 'Dumbbell');
  assert.equal(formatExerciseCombinedDisplayLabel({
    canonical_name: 'Bench Press',
    variation: 'Base',
    position: 'Supine',
    grip: 'Neutral',
    equipment: 'Dumbbell',
  }), 'Bench Press (Dumbbell)');

  assert.equal(
    formatExerciseDisplayLabel({
      canonical_name: 'Bench Press',
      variation: 'Decline',
      position: 'Supine',
      grip: 'Overhand',
      equipment: 'Barbell',
    }),
    'Decline Bench Press',
  );

  assert.equal(
    formatExerciseDisplayLabel({
      canonical_name: 'Bench Press',
      variation: 'Reverse Grip',
      position: 'Supine',
      grip: 'Underhand',
      equipment: 'Barbell',
    }),
    'Reverse Grip Bench Press',
  );

  assert.equal(
    formatExerciseDisplayLabel({
      canonical_name: 'Row',
      variation: 'Base',
      position: 'Seated',
      grip: 'Underhand',
      equipment: 'Cable',
    }),
    'Row',
  );
});

test('catalog resolution supports exact deterministic labels, exact aliases, and exact user labels', () => {
  const catalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
        search_aliases: ['Barbell Bench Press'],
      },
    ],
    userExercises: [
      {
        id: 'user-pushdown',
        canonical_name: 'Cable Pushdown',
        variation: 'Base',
        equipment: 'Cable',
      },
    ],
  });

  const deterministicResolution = resolveApprovedExerciseName(
    'Bench Press — Base — Barbell',
    catalog,
  );
  const displayResolution = resolveApprovedExerciseName('Bench Press (Barbell)', catalog);
  const aliasResolution = resolveApprovedExerciseName('Barbell Bench Press', catalog);
  const userResolution = resolveApprovedExerciseName(
    'Cable Pushdown — Base — Cable',
    catalog,
  );
  const userDisplayResolution = resolveApprovedExerciseName('Cable Pushdown (Cable)', catalog);

  assert.equal(deterministicResolution.status, 'resolved');
  assert.equal(deterministicResolution.sourceType, 'official');
  assert.equal(deterministicResolution.sourceId, 'official-bench');
  assert.equal(deterministicResolution.displayLabel, 'Bench Press');
  assert.equal(deterministicResolution.equipmentLabel, 'Barbell');
  assert.equal(deterministicResolution.deterministicLabel, 'Bench Press — Base — Barbell');
  assert.equal(deterministicResolution.matchedBy, 'deterministic_label');
  assert.equal(deterministicResolution.matchedKey, 'Bench Press — Base — Barbell');

  assert.equal(aliasResolution.status, 'resolved');
  assert.equal(aliasResolution.sourceType, 'official');
  assert.equal(aliasResolution.sourceId, 'official-bench');
  assert.equal(aliasResolution.matchedBy, 'official_alias');
  assert.equal(aliasResolution.matchedKey, 'Barbell Bench Press');

  assert.equal(displayResolution.status, 'resolved');
  assert.equal(displayResolution.sourceType, 'official');
  assert.equal(displayResolution.sourceId, 'official-bench');
  assert.equal(displayResolution.displayLabel, 'Bench Press');
  assert.equal(displayResolution.equipmentLabel, 'Barbell');
  assert.equal(displayResolution.matchedBy, 'display_label');
  assert.equal(displayResolution.matchedKey, 'Bench Press (Barbell)');

  assert.equal(userResolution.status, 'resolved');
  assert.equal(userResolution.sourceType, 'user');
  assert.equal(userResolution.sourceId, 'user-pushdown');
  assert.equal(userResolution.displayLabel, 'Cable Pushdown');
  assert.equal(userResolution.equipmentLabel, 'Cable');
  assert.equal(userResolution.deterministicLabel, 'Cable Pushdown — Base — Cable');
  assert.equal(userResolution.matchedBy, 'deterministic_label');
  assert.equal(userResolution.matchedKey, 'Cable Pushdown — Base — Cable');

  assert.equal(userDisplayResolution.status, 'resolved');
  assert.equal(userDisplayResolution.sourceType, 'user');
  assert.equal(userDisplayResolution.sourceId, 'user-pushdown');
  assert.equal(userDisplayResolution.matchedBy, 'display_label');
  assert.equal(userDisplayResolution.matchedKey, 'Cable Pushdown (Cable)');
});

test('catalog resolution returns unresolved statuses for not-found and ambiguous exact keys', () => {
  const catalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-a',
        canonical_name: 'Synthetic Movement A',
        variation: 'Base',
        equipment: 'Bodyweight',
        search_aliases: ['Shared Alias'],
      },
      {
        id: 'official-b',
        canonical_name: 'Synthetic Movement B',
        variation: 'Base',
        equipment: 'Bodyweight',
        search_aliases: ['Shared Alias'],
      },
    ],
    userExercises: [],
  });

  const notFound = resolveApprovedExerciseName('Missing Movement', catalog);
  const ambiguous = resolveApprovedExerciseName('Shared Alias', catalog);

  assert.deepEqual(notFound, {
    status: 'unresolved_not_found',
    matchedKey: 'Missing Movement',
    matches: [],
  });

  assert.equal(ambiguous.status, 'unresolved_ambiguous');
  assert.equal(ambiguous.matchedKey, 'Shared Alias');
  assert.deepEqual(
    ambiguous.matches.map((match) => match.sourceId).sort(),
    ['official-a', 'official-b'],
  );
});

test('stable protocol labels prefer display, then combined display, then deterministic label', () => {
  const catalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-arnold',
        canonical_name: 'Arnold Press',
        variation: 'Base',
        position: 'Seated',
        equipment: 'Dumbbell',
      },
      {
        id: 'official-bench-dumbbell',
        canonical_name: 'Bench Press',
        variation: 'Base',
        position: 'Supine',
        grip: 'Neutral',
        equipment: 'Dumbbell',
      },
      {
        id: 'official-bench-barbell-overhand',
        canonical_name: 'Bench Press',
        variation: 'Base',
        position: 'Supine',
        grip: 'Overhand',
        equipment: 'Barbell',
      },
      {
        id: 'official-bench-barbell-neutral',
        canonical_name: 'Bench Press',
        variation: 'Base',
        position: 'Supine',
        grip: 'Neutral',
        equipment: 'Barbell',
      },
    ],
    userExercises: [],
  });

  const arnold = catalog.options.find((option) => option.sourceId === 'official-arnold');
  const benchDumbbell = catalog.options.find((option) => option.sourceId === 'official-bench-dumbbell');
  const benchBarbell = catalog.options.find((option) => option.sourceId === 'official-bench-barbell-overhand');

  assert.ok(arnold);
  assert.ok(benchDumbbell);
  assert.ok(benchBarbell);

  assert.equal(formatStableExerciseProtocolLabel(catalog, arnold), 'Arnold Press');
  assert.equal(formatStableExerciseProtocolLabel(catalog, benchDumbbell), 'Bench Press (Dumbbell)');
  assert.equal(
    formatStableExerciseProtocolLabel(catalog, benchBarbell),
    'Bench Press — Base — Supine — Overhand — Barbell',
  );
});

test('display-label collisions remain ambiguous instead of auto-resolving', () => {
  const catalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-close-a',
        canonical_name: 'Bench Press',
        variation: 'Close Grip',
        equipment: 'Barbell',
      },
      {
        id: 'official-close-b',
        canonical_name: 'Bench Press',
        variation: 'Close Grip',
        equipment: 'Barbell',
      },
    ],
    userExercises: [],
  });

  const ambiguous = resolveApprovedExerciseName('Close Grip Bench Press (Barbell)', catalog);

  assert.equal(ambiguous.status, 'unresolved_ambiguous');
  assert.equal(ambiguous.matchedKey, 'Close Grip Bench Press (Barbell)');
  assert.deepEqual(
    ambiguous.matches.map((match) => match.sourceId).sort(),
    ['official-close-a', 'official-close-b'],
  );
});

test('structured official matching treats Base and missing variation as compatible', () => {
  const catalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench-dumbbell',
        canonical_name: 'Bench Press',
        variation: null,
        equipment: 'Dumbbell',
        search_aliases: ['Bench Press (Dumbbell)'],
      },
    ],
    userExercises: [],
  });

  const match = findUniqueStructuredOfficialExerciseMatch(
    catalog,
    'Bench Press — Base — Dumbbell',
  );

  assert.ok(match);
  assert.equal(match.sourceId, 'official-bench-dumbbell');
  assert.equal(match.deterministicLabel, 'Bench Press — Dumbbell');
});

test('ranked approved exercise search surfaces official live-catalog matches for deterministic imports', () => {
  const catalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench-dumbbell',
        canonical_name: 'Bench Press',
        variation: null,
        equipment: 'Dumbbell',
        search_aliases: ['Bench Press (Dumbbell)'],
      },
      {
        id: 'official-seated-row',
        canonical_name: 'Seated Row',
        variation: null,
        equipment: 'Cable',
        search_aliases: ['Seated Row (Cable)'],
      },
      {
        id: 'official-bench-barbell',
        canonical_name: 'Bench Press',
        variation: null,
        equipment: 'Barbell',
        search_aliases: ['Bench Press (Barbell)'],
      },
    ],
    userExercises: [],
  });

  const benchResults = searchApprovedExerciseOptions(
    catalog.options,
    'Bench Press — Base — Dumbbell',
  );
  const rowResults = searchApprovedExerciseOptions(
    catalog.options,
    'Seated Row — Base — Cable',
  );

  assert.equal(benchResults[0]?.sourceId, 'official-bench-dumbbell');
  assert.equal(rowResults[0]?.sourceId, 'official-seated-row');
});

test('approved prompt lists emit unique deterministic labels only', () => {
  const catalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
        search_aliases: ['Barbell Bench Press'],
      },
    ],
    userExercises: [
      {
        id: 'user-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
      },
      {
        id: 'user-row',
        canonical_name: 'Dumbbell Row',
        variation: 'Base',
        equipment: 'Dumbbell',
      },
    ],
  });

  assert.deepEqual(buildApprovedExercisePromptList(catalog.options), [
    'Bench Press — Base — Barbell',
    'Dumbbell Row — Base — Dumbbell',
  ]);
});
