const uuidPattern =
  '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const uuidV7Pattern =
  '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const timestampPattern = '(?:[zZ]|[+-][0-9]{2}:[0-9]{2})$';
const codePattern = '^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$';

const portableInteger = {
  maximum: 9_007_199_254_740_991,
  minimum: 0,
  type: 'integer',
} as const;

const positivePortableInteger = {
  ...portableInteger,
  minimum: 1,
} as const;

const codeSchema = {
  maxLength: 64,
  minLength: 1,
  pattern: codePattern,
  type: 'string',
} as const;

const safeMessageSchema = {
  maxLength: 500,
  minLength: 1,
  pattern: '^[^\\u0000-\\u001f\\u007f]+$',
  type: 'string',
} as const;

const opaqueTokenSchema = {
  maxLength: 4096,
  minLength: 1,
  pattern: '^[^\\s\\u0000-\\u001f\\u007f]+$',
  type: 'string',
} as const;

const timestampSchema = {
  pattern: timestampPattern,
  type: 'string',
} as const;

const requestPayloadSchema = {
  additionalProperties: true,
  type: 'object',
} as const;

const emptyRecordSchema = {
  additionalProperties: false,
  maxProperties: 0,
  type: 'object',
} as const;

const weightRecordSchema = {
  additionalProperties: false,
  properties: {
    sync_id: { pattern: uuidPattern, type: 'string' },
    weight_kg: { exclusiveMinimum: 0, type: 'number' },
    logged_at: timestampSchema,
    log_source: { maxLength: 64, minLength: 1, type: 'string' },
    server_version: positivePortableInteger,
  },
  required: [
    'sync_id',
    'weight_kg',
    'logged_at',
    'log_source',
    'server_version',
  ],
  type: 'object',
} as const;

const waterRecordSchema = {
  additionalProperties: false,
  properties: {
    sync_id: { pattern: uuidPattern, type: 'string' },
    amount_ml: { maximum: 2_147_483_647, minimum: 1, type: 'integer' },
    logged_at: timestampSchema,
    server_version: positivePortableInteger,
  },
  required: ['sync_id', 'amount_ml', 'logged_at', 'server_version'],
  type: 'object',
} as const;

const nullableNumber = { type: ['number', 'null'] } as const;
const recordIdSchema = {
  anyOf: [positivePortableInteger, { pattern: uuidPattern, type: 'string' }],
} as const;
/** Pulled weight goal: payload v1 plus server fields; never owner fields. */
const weightGoalRecordSchema = {
  additionalProperties: false,
  type: 'object',
  required: [
    'target_weight_kg',
    'start_weight_kg',
    'start_date',
    'target_date',
    'weekly_rate_kg',
    'active',
    'weigh_in_weekday',
    'mode',
    'id',
    'entity_id',
    'sync_id',
    'server_version',
    'created_at',
    'updated_at',
  ],
  properties: {
    target_weight_kg: { type: 'number' },
    start_weight_kg: nullableNumber,
    start_date: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
    target_date: {
      type: ['string', 'null'],
      pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
    },
    weekly_rate_kg: nullableNumber,
    active: { type: 'boolean' },
    weigh_in_weekday: { type: ['integer', 'null'], minimum: 1, maximum: 7 },
    mode: { enum: ['static', 'adaptive'], type: 'string' },
    id: recordIdSchema,
    entity_id: { pattern: uuidPattern, type: 'string' },
    sync_id: { pattern: uuidPattern, type: 'string' },
    server_version: positivePortableInteger,
    created_at: timestampSchema,
    updated_at: timestampSchema,
  },
} as const;
/** Pulled private preference: payload v1 plus server fields. */
const privatePreferenceRecordSchema = {
  additionalProperties: false,
  type: 'object',
  required: [
    'key',
    'value',
    'updated_at',
    'id',
    'entity_id',
    'server_version',
    'created_at',
  ],
  properties: {
    key: { type: 'string', pattern: '^[a-z0-9_.-]{1,64}$' },
    value: {},
    updated_at: timestampSchema,
    id: recordIdSchema,
    entity_id: { pattern: uuidPattern, type: 'string' },
    server_version: positivePortableInteger,
    created_at: timestampSchema,
  },
} as const;

const canonicalRecordSchema = {
  oneOf: [
    weightRecordSchema,
    waterRecordSchema,
    {
      additionalProperties: false,
      type: 'object',
      required: ['sync_id', 'server_version', 'legacy_id', 'snapshot'],
      properties: {
        sync_id: { pattern: uuidPattern, type: 'string' },
        server_version: positivePortableInteger,
        // Stop on the valid native ID type before another union branch can coerce it.
        legacy_id: {
          anyOf: [
            positivePortableInteger,
            { pattern: uuidPattern, type: 'string' },
          ],
        },
        snapshot: { type: 'object', additionalProperties: true },
        references: {
          type: 'object',
          additionalProperties: {
            anyOf: [{ type: 'null' }, { type: 'string', pattern: uuidPattern }],
          },
        },
        device_identity: { type: 'object', additionalProperties: true },
      },
    },
    weightGoalRecordSchema,
    privatePreferenceRecordSchema,
  ],
} as const;

const canonicalRecordOrTombstoneSchema = {
  oneOf: [canonicalRecordSchema, emptyRecordSchema],
} as const;

const entityTypeSchema = {
  enum: [
    'weight_entry',
    'water_entry',
    'workout',
    'custom_exercise',
    'routine',
    'training_program',
    'planned_workout',
    'planned_recovery',
    'recovery_session',
    'food_log',
    'fasting_session',
    'recipe',
    'custom_food',
    'library_favorite',
    'nutrition_goal',
    'nutrition_checkin',
    'nutrition_preferences',
    'tdee_day_decision',
    'health_activity',
    'health_summary',
    'weight_goal',
    'private_preference',
  ],
  type: 'string',
} as const;

const domainSchema = {
  enum: [
    'weight',
    'water',
    'workouts',
    'custom_exercises',
    'routines',
    'planner',
    'nutrition',
    'health',
    'weight_goals',
    'private_preferences',
  ],
  type: 'string',
} as const;

const commandSchema = {
  additionalProperties: false,
  properties: {
    operation_id: { pattern: uuidV7Pattern, type: 'string' },
    device_id: { pattern: uuidV7Pattern, type: 'string' },
    entity_type: entityTypeSchema,
    entity_id: { pattern: uuidPattern, type: 'string' },
    command: {
      maxLength: 64,
      pattern: '^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$',
      type: 'string',
    },
    base_version: portableInteger,
    payload_version: positivePortableInteger,
    created_at: timestampSchema,
    payload: requestPayloadSchema,
  },
  required: [
    'operation_id',
    'device_id',
    'entity_type',
    'entity_id',
    'command',
    'base_version',
    'payload_version',
    'created_at',
    'payload',
  ],
  type: 'object',
} as const;

const discoveryProperties = {
  account_setup: {
    additionalProperties: false,
    properties: {
      schema_version: { const: 1, type: 'integer' },
      auth_public_key: { minLength: 1, maxLength: 4096, type: 'string' },
      operator_name: { minLength: 1, maxLength: 120, type: 'string' },
      privacy_notice: { minLength: 1, maxLength: 4096, type: 'string' },
      support_contact: { minLength: 1, maxLength: 512, type: 'string' },
    },
    required: [
      'schema_version',
      'auth_public_key',
      'operator_name',
      'privacy_notice',
      'support_contact',
    ],
    type: 'object',
  },
  discovery_version: { const: 1, type: 'integer' },
  instance_id: { pattern: uuidPattern, type: 'string' },
  canonical_origin: { minLength: 1, type: 'string' },
  api_base_uri: { minLength: 1, type: 'string' },
  supported_api_versions: {
    items: { const: 1, type: 'integer' },
    maxItems: 1,
    minItems: 1,
    type: 'array',
  },
  auth_issuer: { minLength: 1, type: 'string' },
  capabilities: {
    items: codeSchema,
    minItems: 1,
    type: 'array',
    uniqueItems: true,
  },
  minimum_client_version: positivePortableInteger,
} as const;

const requiredDiscoveryProperties = Object.keys(discoveryProperties).filter(
  (key) => key !== 'account_setup',
);

export const discoveryResponseSchema = {
  additionalProperties: false,
  properties: discoveryProperties,
  required: requiredDiscoveryProperties,
  type: 'object',
} as const;

export const instanceResponseSchema = {
  additionalProperties: false,
  properties: {
    ...discoveryProperties,
    server_time: timestampSchema,
    sync: {
      additionalProperties: false,
      properties: {
        protocol_versions: {
          items: { const: 1, type: 'integer' },
          maxItems: 1,
          minItems: 1,
          type: 'array',
        },
        domains: {
          items: domainSchema,
          minItems: 1,
          type: 'array',
          uniqueItems: true,
        },
        maximum_push_operations: positivePortableInteger,
        default_pull_limit: positivePortableInteger,
        maximum_pull_limit: positivePortableInteger,
        receipt_retention_days: positivePortableInteger,
        tombstone_retention_days: positivePortableInteger,
        cursor_retention_days: positivePortableInteger,
      },
      required: [
        'protocol_versions',
        'domains',
        'maximum_push_operations',
        'default_pull_limit',
        'maximum_pull_limit',
        'receipt_retention_days',
        'tombstone_retention_days',
        'cursor_retention_days',
      ],
      type: 'object',
    },
  },
  required: [...requiredDiscoveryProperties, 'server_time', 'sync'],
  type: 'object',
} as const;

export const deviceRegistrationResponseSchema = {
  additionalProperties: false,
  properties: {
    device_id: { pattern: uuidV7Pattern, type: 'string' },
    device_status: { const: 'active', type: 'string' },
    protocol_version: { const: 1, type: 'integer' },
    minimum_client_version: positivePortableInteger,
    registered_at: timestampSchema,
    last_seen_at: timestampSchema,
    server_time: timestampSchema,
  },
  required: [
    'device_id',
    'device_status',
    'protocol_version',
    'minimum_client_version',
    'registered_at',
    'last_seen_at',
    'server_time',
  ],
  type: 'object',
} as const;

const conflictCommonProperties = {
  code: codeSchema,
  entity_type: entityTypeSchema,
  entity_id: { pattern: uuidPattern, type: 'string' },
  base_version: portableInteger,
  server_version: positivePortableInteger,
  server_changed_at: timestampSchema,
  message: safeMessageSchema,
} as const;

const conflictRequired = [
  'code',
  'entity_type',
  'entity_id',
  'base_version',
  'server_version',
  'server_change_type',
  'server_changed_at',
  'server_record',
] as const;

const conflictReplySchema = {
  oneOf: [
    {
      additionalProperties: false,
      properties: {
        ...conflictCommonProperties,
        server_change_type: { const: 'upsert', type: 'string' },
        server_record: canonicalRecordSchema,
      },
      required: conflictRequired,
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...conflictCommonProperties,
        server_change_type: { const: 'delete', type: 'string' },
        server_record: emptyRecordSchema,
      },
      required: conflictRequired,
      type: 'object',
    },
  ],
} as const;

const operationEffectSchema = {
  oneOf: [
    {
      additionalProperties: false,
      type: 'object',
      required: [
        'entity_type',
        'entity_id',
        'version',
        'changed_at',
        'change_type',
        'record',
      ],
      properties: {
        entity_type: entityTypeSchema,
        entity_id: { pattern: uuidPattern, type: 'string' },
        version: positivePortableInteger,
        changed_at: timestampSchema,
        change_type: { const: 'upsert', type: 'string' },
        record: canonicalRecordSchema,
      },
    },
    {
      additionalProperties: false,
      type: 'object',
      required: [
        'entity_type',
        'entity_id',
        'version',
        'changed_at',
        'change_type',
      ],
      properties: {
        entity_type: entityTypeSchema,
        entity_id: { pattern: uuidPattern, type: 'string' },
        version: positivePortableInteger,
        changed_at: timestampSchema,
        change_type: { const: 'delete', type: 'string' },
        record: emptyRecordSchema,
      },
    },
  ],
} as const;
const operationBaseProperties = {
  operation_effects: {
    type: 'array',
    maxItems: 400,
    items: operationEffectSchema,
  },
  operation_id: { pattern: uuidV7Pattern, type: 'string' },
} as const;

const operationReplySchema = {
  oneOf: [
    {
      additionalProperties: false,
      properties: {
        ...operationBaseProperties,
        operation_status: { const: 'applied', type: 'string' },
        server_version: positivePortableInteger,
        server_record: canonicalRecordOrTombstoneSchema,
      },
      required: [
        'operation_id',
        'operation_status',
        'server_version',
        'server_record',
      ],
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...operationBaseProperties,
        operation_status: { const: 'duplicate', type: 'string' },
        server_version: positivePortableInteger,
        server_record: canonicalRecordOrTombstoneSchema,
      },
      required: [
        'operation_id',
        'operation_status',
        'server_version',
        'server_record',
      ],
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...operationBaseProperties,
        operation_status: { const: 'conflict', type: 'string' },
        conflict: conflictReplySchema,
      },
      required: ['operation_id', 'operation_status', 'conflict'],
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...operationBaseProperties,
        operation_status: { const: 'rejected', type: 'string' },
        error_code: codeSchema,
        error_message: safeMessageSchema,
      },
      required: ['operation_id', 'operation_status', 'error_code'],
      type: 'object',
    },
  ],
} as const;

const pushCommonProperties = {
  request_id: { pattern: uuidV7Pattern, type: 'string' },
  server_time: timestampSchema,
} as const;

export const pushResponseSchema = {
  oneOf: [
    {
      additionalProperties: false,
      properties: {
        ...pushCommonProperties,
        request_status: { const: 'accepted', type: 'string' },
        operation_results: {
          items: operationReplySchema,
          maxItems: 100,
          minItems: 1,
          type: 'array',
        },
      },
      required: [
        'request_id',
        'request_status',
        'server_time',
        'operation_results',
      ],
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...pushCommonProperties,
        request_status: { const: 'rejected', type: 'string' },
        operation_results: { maxItems: 0, type: 'array' },
        request_error_code: codeSchema,
        request_error_message: safeMessageSchema,
      },
      required: [
        'request_id',
        'request_status',
        'server_time',
        'operation_results',
        'request_error_code',
      ],
      type: 'object',
    },
  ],
} as const;

const changeCommonProperties = {
  cursor: positivePortableInteger,
  entity_type: entityTypeSchema,
  entity_id: { pattern: uuidPattern, type: 'string' },
  version: positivePortableInteger,
  changed_at: timestampSchema,
} as const;

const changeReplySchema = {
  oneOf: [
    {
      additionalProperties: false,
      properties: {
        ...changeCommonProperties,
        change_type: { const: 'upsert', type: 'string' },
        record: canonicalRecordSchema,
      },
      required: [
        'cursor',
        'entity_type',
        'entity_id',
        'change_type',
        'version',
        'changed_at',
        'record',
      ],
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...changeCommonProperties,
        change_type: { const: 'delete', type: 'string' },
      },
      required: [
        'cursor',
        'entity_type',
        'entity_id',
        'change_type',
        'version',
        'changed_at',
      ],
      type: 'object',
    },
  ],
} as const;

export const changePageResponseSchema = {
  additionalProperties: false,
  properties: {
    pull_status: { const: 'changes', type: 'string' },
    domain: domainSchema,
    from_cursor: portableInteger,
    next_cursor: portableInteger,
    has_more: { type: 'boolean' },
    server_time: timestampSchema,
    changes: { items: changeReplySchema, maxItems: 1000, type: 'array' },
  },
  required: [
    'pull_status',
    'domain',
    'from_cursor',
    'next_cursor',
    'has_more',
    'server_time',
    'changes',
  ],
  type: 'object',
} as const;

export const fullResyncRequiredResponseSchema = {
  additionalProperties: false,
  properties: {
    pull_status: { const: 'full_resync_required', type: 'string' },
    domain: domainSchema,
    reason_code: codeSchema,
    snapshot_cursor: portableInteger,
    resync_token: opaqueTokenSchema,
    expires_at: timestampSchema,
    server_time: timestampSchema,
  },
  required: [
    'pull_status',
    'domain',
    'reason_code',
    'snapshot_cursor',
    'resync_token',
    'expires_at',
    'server_time',
  ],
  type: 'object',
} as const;

export const pullResponseSchema = {
  oneOf: [changePageResponseSchema, fullResyncRequiredResponseSchema],
} as const;

const snapshotRecordSchema = {
  additionalProperties: false,
  properties: {
    entity_type: entityTypeSchema,
    entity_id: { pattern: uuidPattern, type: 'string' },
    change_type: { const: 'upsert', type: 'string' },
    version: positivePortableInteger,
    changed_at: timestampSchema,
    record: canonicalRecordSchema,
  },
  required: [
    'entity_type',
    'entity_id',
    'change_type',
    'version',
    'changed_at',
    'record',
  ],
  type: 'object',
} as const;

const snapshotCommonProperties = {
  domain: domainSchema,
  snapshot_cursor: portableInteger,
  server_time: timestampSchema,
  records: { items: snapshotRecordSchema, maxItems: 1000, type: 'array' },
} as const;

export const snapshotResponseSchema = {
  oneOf: [
    {
      additionalProperties: false,
      properties: {
        ...snapshotCommonProperties,
        has_more: { const: true, type: 'boolean' },
        next_page_token: opaqueTokenSchema,
      },
      required: [
        'domain',
        'snapshot_cursor',
        'has_more',
        'server_time',
        'records',
        'next_page_token',
      ],
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...snapshotCommonProperties,
        has_more: { const: false, type: 'boolean' },
      },
      required: [
        'domain',
        'snapshot_cursor',
        'has_more',
        'server_time',
        'records',
      ],
      type: 'object',
    },
  ],
} as const;

const errorCommonProperties = {
  code: codeSchema,
  message: safeMessageSchema,
  request_id: { maxLength: 128, minLength: 1, type: 'string' },
} as const;

const errorDetailSchema = {
  oneOf: [
    {
      additionalProperties: false,
      properties: {
        ...errorCommonProperties,
        failure_kind: {
          enum: ['authentication_required', 'permanent_request', 'unexpected'],
          type: 'string',
        },
      },
      required: ['failure_kind', 'code', 'request_id'],
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...errorCommonProperties,
        failure_kind: { const: 'retryable_transport', type: 'string' },
        retry_after_seconds: positivePortableInteger,
      },
      required: ['failure_kind', 'code', 'request_id'],
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...errorCommonProperties,
        failure_kind: { const: 'rate_limited', type: 'string' },
        retry_after_seconds: positivePortableInteger,
      },
      required: ['failure_kind', 'code', 'request_id', 'retry_after_seconds'],
      type: 'object',
    },
    {
      additionalProperties: false,
      properties: {
        ...errorCommonProperties,
        failure_kind: { const: 'client_upgrade_required', type: 'string' },
        minimum_client_version: positivePortableInteger,
      },
      required: [
        'failure_kind',
        'code',
        'request_id',
        'minimum_client_version',
      ],
      type: 'object',
    },
  ],
} as const;

export const errorResponseSchema = {
  additionalProperties: false,
  properties: { error: errorDetailSchema },
  required: ['error'],
  type: 'object',
} as const;

export const healthSchema = {
  response: {
    200: {
      additionalProperties: false,
      properties: { status: { const: 'ok', type: 'string' } },
      required: ['status'],
      type: 'object',
    },
  },
} as const;

export const readinessSchema = {
  response: {
    200: {
      additionalProperties: false,
      properties: { status: { const: 'ready', type: 'string' } },
      required: ['status'],
      type: 'object',
    },
  },
} as const;

export const discoverySchema = {
  response: { 200: discoveryResponseSchema },
} as const;

export const instanceSchema = {
  response: { 200: instanceResponseSchema },
} as const;

export const deviceRegistrationSchema = {
  body: {
    additionalProperties: false,
    properties: {
      protocol_version: positivePortableInteger,
      client_version: positivePortableInteger,
      platform: { enum: ['android', 'ios'], type: 'string' },
      app_version: { maxLength: 64, minLength: 1, type: 'string' },
      app_build: positivePortableInteger,
    },
    required: [
      'protocol_version',
      'client_version',
      'platform',
      'app_version',
      'app_build',
    ],
    type: 'object',
  },
  params: {
    additionalProperties: false,
    properties: { deviceId: { pattern: uuidV7Pattern, type: 'string' } },
    required: ['deviceId'],
    type: 'object',
  },
  response: { 200: deviceRegistrationResponseSchema },
} as const;

export const pushSchema = {
  body: {
    additionalProperties: false,
    properties: {
      request_id: { pattern: uuidV7Pattern, type: 'string' },
      protocol_version: positivePortableInteger,
      client_version: positivePortableInteger,
      sent_at: timestampSchema,
      commands: {
        items: commandSchema,
        minItems: 1,
        type: 'array',
      },
    },
    required: [
      'request_id',
      'protocol_version',
      'client_version',
      'sent_at',
      'commands',
    ],
    type: 'object',
  },
  response: { 200: pushResponseSchema },
} as const;

export const pullSchema = {
  querystring: {
    additionalProperties: false,
    properties: {
      device_id: { pattern: uuidV7Pattern, type: 'string' },
      domain: domainSchema,
      protocol_version: positivePortableInteger,
      client_version: positivePortableInteger,
      after_cursor: portableInteger,
      limit: { maximum: 1000, minimum: 1, type: 'integer' },
    },
    required: [
      'device_id',
      'domain',
      'protocol_version',
      'client_version',
      'after_cursor',
      'limit',
    ],
    type: 'object',
  },
  response: { 200: pullResponseSchema },
} as const;

export const snapshotSchema = {
  body: {
    additionalProperties: false,
    properties: {
      device_id: { pattern: uuidV7Pattern, type: 'string' },
      domain: domainSchema,
      protocol_version: positivePortableInteger,
      client_version: positivePortableInteger,
      snapshot_cursor: portableInteger,
      resync_token: opaqueTokenSchema,
      page_token: opaqueTokenSchema,
      limit: { maximum: 1000, minimum: 1, type: 'integer' },
    },
    required: [
      'device_id',
      'domain',
      'protocol_version',
      'client_version',
      'snapshot_cursor',
      'resync_token',
      'limit',
    ],
    type: 'object',
  },
  response: { 200: snapshotResponseSchema },
} as const;

export const responseSchemas = Object.freeze({
  changePage: changePageResponseSchema,
  deviceRegistration: deviceRegistrationResponseSchema,
  discovery: discoveryResponseSchema,
  error: errorResponseSchema,
  fullResyncRequired: fullResyncRequiredResponseSchema,
  instance: instanceResponseSchema,
  pull: pullResponseSchema,
  push: pushResponseSchema,
  snapshot: snapshotResponseSchema,
});
