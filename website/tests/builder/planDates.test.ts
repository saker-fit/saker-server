import test from 'node:test';
import assert from 'node:assert/strict';

const {
  addDaysToDateString,
  diffDateStringsInDays,
  getCurrentDateString,
  getCurrentPlanDayIndex,
  getDateStringInTimeZone,
  getZonedDayStartIso,
  isSameCalendarDateInTimeZone,
  resolveEffectivePlanTimeZone,
} = await import('../../lib/plans/planDates.ts');

test('resolveEffectivePlanTimeZone prefers the stored plan timezone', () => {
  assert.equal(
    resolveEffectivePlanTimeZone({
      planTimeZone: 'Asia/Tokyo',
      accountTimeZone: 'America/Los_Angeles',
      browserTimeZone: 'Europe/London',
    }),
    'Asia/Tokyo',
  );
});

test('resolveEffectivePlanTimeZone falls back to the browser timezone when nothing is stored', () => {
  assert.equal(
    resolveEffectivePlanTimeZone({
      browserTimeZone: 'America/Chicago',
    }),
    'America/Chicago',
  );
});

test('current plan day uses the effective timezone instead of UTC rollover near midnight', () => {
  const currentDay = getCurrentPlanDayIndex({
    startDate: '2026-03-17',
    weekCount: 1,
    now: new Date('2026-03-18T00:30:00Z'),
    browserTimeZone: 'America/Los_Angeles',
  });

  assert.equal(currentDay, 1);
  assert.equal(
    getCurrentDateString({
      now: new Date('2026-03-18T00:30:00Z'),
      browserTimeZone: 'America/Los_Angeles',
    }),
    '2026-03-17',
  );
});

test('date-only helpers do not shift east-of-UTC plan dates by one day', () => {
  assert.equal(addDaysToDateString('2026-03-18', 0), '2026-03-18');
  assert.equal(addDaysToDateString('2026-03-18', 1), '2026-03-19');
  assert.equal(diffDateStringsInDays('2026-03-18', '2026-03-19'), 1);
  assert.equal(
    getDateStringInTimeZone(new Date('2026-03-17T15:30:00Z'), 'Asia/Tokyo'),
    '2026-03-18',
  );
});

test('calendar comparisons happen in the requested timezone', () => {
  assert.equal(
    isSameCalendarDateInTimeZone(
      new Date('2026-03-18T00:30:00Z'),
      new Date('2026-03-18T06:30:00Z'),
      'America/Los_Angeles',
    ),
    true,
  );
});

test('civil midnight respects Arizona, positive offsets and daylight-saving transitions',()=>{
  assert.equal(getZonedDayStartIso('2026-10-05','America/Phoenix'),'2026-10-05T07:00:00.000Z');
  assert.equal(getZonedDayStartIso('2026-10-05','Pacific/Kiritimati'),'2026-10-04T10:00:00.000Z');
  assert.equal(Date.parse(getZonedDayStartIso('2026-03-09','America/New_York'))-Date.parse(getZonedDayStartIso('2026-03-08','America/New_York')),23*3600*1000);
});
