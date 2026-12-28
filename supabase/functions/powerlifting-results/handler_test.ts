import { assertEquals } from 'jsr:@std/assert@1';
import {
  createPowerliftingResultsHandler,
  type LinkOutcome,
  type LinkRequest,
  REQUESTS_PER_MINUTE,
} from './handler.ts';
import { lifterRows, plainName } from './results.ts';

const ENTRIES = `\uFEFFPlace,Sex,Name,Event,Division,WeightClassKg,Equipment,BodyweightKg,Best3SquatKg,Best3BenchKg,Best3DeadliftKg,TotalKg,BirthYear
1,F,Jane Doe #1,SBD,Open,75,Raw,73.2,140,75,165,380,1990
1,F,Jane Doe #1,SBD,Masters,75,Raw,73.2,140,75,165,380,1990
2,F,Jane Doe #2,SBD,Open,60,Raw,59.1,100,55,125,280,2001
1,F,José O'Neil,B,Open,75,Raw,73,,80,,80,
DQ,F,Mary Major,SBD,Open,75,Raw,73,-140,75,165,,1990
1,F,Kid Young,SBD,Teen,60,Raw,59,80,40,90,210,2012
1,F,Hidden Person,SBD,Open,60,Raw,59,80,40,90,210,1990
`;
const ENTRY = '22222222-2222-4222-8222-222222222222';

function setup({ birthYear = null as number | null, outcome = 'linked' as LinkOutcome, status = 200, privacy = 200 } = {}) {
  const urls: string[] = [];
  const links: LinkRequest[] = [];
  const handler = createPowerliftingResultsHandler({
    authenticate: (token) => Promise.resolve(token === 'good' ? 'user-1' : null),
    meet: (id) => Promise.resolve(id === 'cur-opl-uspa-1' ? { path: 'uspa/1', date: '2025-06-21' } : null),
    birthYear: () => Promise.resolve(birthYear),
    link: (request) => (links.push(request), Promise.resolve(outcome)),
    fetch: (url) => {
      urls.push(url);
      return Promise.resolve(url.endsWith('privacy.csv')
        ? new Response('Name\nHidden Person\n', { status: privacy })
        : new Response(ENTRIES, { status }));
    },
  });
  const ask = async (body: Record<string, unknown>, token = 'good') => {
    const response = await handler(new Request('http://x/powerlifting-results', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'find', race_id: 'cur-opl-uspa-1', ...body }),
    }));
    return { status: response.status, ...(await response.json()) };
  };
  return { ask, urls, links };
}

Deno.test('a name is matched whole, whatever the case, accents and punctuation', () => {
  assertEquals(plainName('  JOSE  ONeil '), plainName("José O'Neil"));
  assertEquals(plainName('Jane Doe #2'), 'jane doe');
  assertEquals(lifterRows(ENTRIES, 'Jane', 2025), []);
  assertEquals(lifterRows(ENTRIES, 'Mary Major', 2025), []);
});

Deno.test('pounds, attempts and approximate ages are read', () => {
  const [row] = lifterRows(
    'Place,Name,Event,Equipment,Squat1Lbs,Squat2Lbs,Squat3Lbs,Best3BenchLbs,TotalLbs,Age\n1,A B,SB,Raw,300,315,-330,225,540,23.5\n',
    'a b', 2025);
  assertEquals([row.squat_kg, row.bench_kg, row.deadlift_kg, row.total_kg], [142.88, 102.06, 0, 244.94]);
  assertEquals(row.birthYears, [2001]);
});

Deno.test('namesakes are separate, divisions joined, and nothing private is sent', async () => {
  const { ask, urls } = setup();
  const answer = await ask({ name: 'jane doe' });
  assertEquals(answer.results.map((r: Record<string, unknown>) => [r.key, r.total_kg, r.divisions]), [
    ['Jane Doe #1|SBD|Raw', 380, ['Open', 'Masters']],
    ['Jane Doe #2|SBD|Raw', 280, ['Open']],
  ]);
  assertEquals(Object.keys(answer.results[0]).filter((k) => /birth|body|full/i.test(k)), []);
  assertEquals(urls[0], 'https://gitlab.com/openpowerlifting/opl-data/-/raw/main/meet-data/uspa/1/entries.csv');
});

Deno.test('the birth year in Saker rules a namesake out', async () => {
  assertEquals((await setup({ birthYear: 2001 }).ask({ name: 'Jane Doe' })).results.length, 1);
  const none = await setup({ birthYear: 1970 }).ask({ name: 'Jane Doe' });
  assertEquals([none.results, none.birth_year_differs], [[], true]);
});

Deno.test('someone under 18 at the meet needs a matching birth year', async () => {
  assertEquals((await setup().ask({ name: 'Kid Young' })).results, []);
  assertEquals((await setup({ birthYear: 2012 }).ask({ name: 'Kid Young' })).results.length, 1);
});

Deno.test('people who asked the project not to be shown are not shown', async () => {
  const answer = await setup().ask({ name: 'Hidden Person' });
  assertEquals([answer.results, answer.birth_year_differs], [[], false]);
  assertEquals((await setup({ privacy: 404 }).ask({ name: 'Jane Doe' })).status, 502);
});

Deno.test('linking sends the published lifts, never the caller\'s', async () => {
  const { ask, links } = setup();
  const link = { action: 'link', name: 'Jane Doe', participation_id: ENTRY };
  assertEquals((await ask({ ...link, key: 'Jane Doe #1|SBD|Raw', total_kg: 999 })).linked, true);
  assertEquals([links[0].totalKg, links[0].userId, links[0].lifterKey.length], [380, 'user-1', 64]);
  await ask({ ...link, key: 'Jane Doe #2|SBD|Raw' });
  assertEquals(links[0].lifterKey === links[1].lifterKey, false);
  assertEquals((await ask({ ...link, key: 'Mary Major|SBD|Raw' })).error, 'result_not_found');
  assertEquals((await setup({ birthYear: 2001 }).ask({ ...link, key: 'Jane Doe #1|SBD|Raw' })).error, 'result_not_found');
  assertEquals((await setup({ outcome: 'taken' }).ask({ ...link, key: 'Jane Doe #1|SBD|Raw' })).error, 'already_linked');
});

Deno.test('what is refused', async () => {
  const { ask, urls } = setup();
  assertEquals((await ask({ name: 'Jane Doe' }, 'bad')).status, 401);
  assertEquals((await ask({ name: 'Jane' })).error, 'full_name_needed');
  assertEquals((await ask({ name: 'Jane Doe', race_id: 'rsu-1' })).status, 400);
  assertEquals((await ask({ name: 'Jane Doe', race_id: 'cur-opl-none' })).status, 404);
  assertEquals((await ask({ name: 'Jane Doe', action: 'link', participation_id: 'x' })).status, 400);
  assertEquals(urls.length, 0);
  assertEquals((await setup({ status: 500 }).ask({ name: 'Jane Doe' })).status, 502);
});

Deno.test('requests are limited per person', async () => {
  const { ask } = setup();
  for (let i = 0; i < REQUESTS_PER_MINUTE; i++) await ask({ name: 'Jane Doe' });
  assertEquals((await ask({ name: 'Jane Doe' })).status, 429);
});
