import { assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { foodRowFromProduct } from './food_row.ts';
import cases from '../../../test/fixtures/off_food_rows.json' with { type: 'json' };

function assertClose(actual: unknown, expected: unknown, path: string) {
  if (typeof expected === 'number') {
    assertAlmostEquals(actual as number, expected, 1e-5, path);
  } else if (typeof expected === 'object' && expected !== null) {
    assertEquals(Object.keys(actual ?? {}).sort(), Object.keys(expected).sort(), path);
    for (const [key, value] of Object.entries(expected)) {
      assertClose((actual as Record<string, unknown>)[key], value, `${path}.${key}`);
    }
  } else {
    assertEquals(actual, expected, path);
  }
}

// test/off_food_rows_test.dart checks the app's parser against the same cases.
for (const { case: name, product, row } of cases) {
  Deno.test(`food row: ${name}`, () => {
    assertClose(foodRowFromProduct(product as Record<string, unknown>), row, name);
  });
}

Deno.test('only plain barcodes and Open Food Facts pictures are kept', () => {
  const product = { code: '4000000000009', product_name: 'Oats', nutriments: {} };
  assertEquals(foodRowFromProduct({ ...product, code: 'rest:x:y' }), null);
  assertEquals(
    foodRowFromProduct({ ...product, image_front_small_url: 'https://evil.example/a.jpg' })?.image_url,
    undefined,
  );
});
