import test from 'node:test';
import assert from 'node:assert/strict';

import { PREMADE_TEMPLATES } from '../../builder/premadeTemplates.ts';
import { buildApprovedExerciseCatalog } from '../../lib/exercises/approvedCatalog.ts';
import { loadLivePremadeCatalogRows } from './premadeCatalogFixture.ts';
import { compileBuilderPlan } from '../../lib/plans/builderCompile.ts';

test('premade templates resolve cleanly against the current live-like catalog labels', () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: loadLivePremadeCatalogRows(),
    userExercises: [],
  });

  for (const template of PREMADE_TEMPLATES) {
    const plan = template.build();
    const sessions = plan.sessions.map((session, index) => ({
      ...session,
      id: `template-session-${template.id}-${index}`,
    }));

    const compileResult = compileBuilderPlan({
      sessions,
      approvedCatalog,
    });

    assert.equal(
      compileResult.status,
      'ok',
      `Expected premade template "${template.id}" to compile without unresolved lifting rows`,
    );
  }
});
