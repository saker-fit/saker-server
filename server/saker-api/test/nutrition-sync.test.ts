import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validateNutritionCommand } from '../src/nutrition-sync.js';
import type { SyncCommand } from '../src/protocol.js';
import { isOffsetTimestamp } from '../src/validation.js';
import { assertSyncPushReply } from '../src/reply-validation.js';

// Synthetic commands collected from the real repositories and wire translator
// exercised in test/nutrition_command_wire_test.dart. No user data or tokens.
const commands = JSON.parse(
  readFileSync(
    new URL('./fixtures/nutrition-dart-commands.json', import.meta.url),
    'utf8',
  ),
) as SyncCommand[];

void test('actual queued Dart nutrition intents retain a compatible API contract', () => {
  assert.equal(commands.length, 30);
  assert.equal(new Set(commands.map((c) => c.command)).size, 20);
  for (const command of commands) {
    const original = structuredClone(command);
    assert.doesNotThrow(
      () => validateNutritionCommand(command, isOffsetTimestamp),
      command.command,
    );
    assert.deepEqual(command, original);
  }
});

void test('each compound nutrition operation rejects a missing companion or authority injection', () => {
  for (const command of commands) {
    const injected = structuredClone(command);
    (injected.payload.intent as Record<string, unknown>).user_id =
      command.device_id;
    assert.throws(
      () => validateNutritionCommand(injected, isOffsetTimestamp),
      command.command,
    );
    const effects = command.payload.effects as unknown[];
    if (effects.length > 1) {
      const incomplete = {
        ...structuredClone(command),
        payload: { ...command.payload, effects: effects.slice(0, -1) },
      };
      assert.throws(
        () => validateNutritionCommand(incomplete, isOffsetTimestamp),
        command.command,
      );
    }
  }
});

void test('native food provider identity must match its frozen meal', () => {
  const source = commands.find((c) => c.command === 'ingest_device_foods');
  assert.ok(source);
  const command = structuredClone(source);
  const intent = command.payload.intent as {
    device_identities: { provider: string }[];
  };
  const identity = intent.device_identities[0];
  assert.ok(identity);
  identity.provider = 'apple_health';
  assert.throws(() => validateNutritionCommand(command, isOffsetTimestamp));
});

void test('nutrition clear and unfavorite receipts accept their declared tombstones', () => {
  const deletes = commands
    .filter(
      (c) =>
        c.command === 'clear_tdee_day_decision' ||
        c.command === 'set_library_favorite',
    )
    .map((c) => {
      const command = structuredClone(c);
      if (command.command === 'set_library_favorite') {
        (command.payload.intent as { is_favorite: boolean }).is_favorite =
          false;
      }
      validateNutritionCommand(command, isOffsetTimestamp);
      return command;
    });
  assert.ok(deletes.length >= 2);
  for (const command of deletes) {
    const version = command.base_version + 1;
    const request = {
      envelope: {
        request_id: command.operation_id,
        protocol_version: 1,
        client_version: 3,
        sent_at: command.created_at,
        commands: [command],
      },
      commandAgeByOperationId: {},
    };
    const reply = {
      request_id: command.operation_id,
      request_status: 'accepted' as const,
      server_time: command.created_at,
      operation_results: [
        {
          operation_id: command.operation_id,
          operation_status: 'applied' as const,
          server_version: version,
          server_record: {},
          operation_effects: [
            {
              entity_type: command.entity_type,
              entity_id: command.entity_id,
              version,
              changed_at: command.created_at,
              change_type: 'delete' as const,
            },
          ],
        },
      ],
    };
    assert.doesNotThrow(
      () => assertSyncPushReply(request, reply),
      command.command,
    );
    if (command.command === 'set_library_favorite') {
      const create = structuredClone(command);
      (create.payload.intent as { is_favorite: boolean }).is_favorite = true;
      assert.throws(() =>
        assertSyncPushReply(
          { ...request, envelope: { ...request.envelope, commands: [create] } },
          reply,
        ),
      );
    }
  }
});
