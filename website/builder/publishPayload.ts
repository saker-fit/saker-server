import { z } from 'zod';
import { sessionSnapshotSchema } from '../lib/templates/snapshots.ts';

const identifier = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string().regex(/^[1-9]\d{0,15}$/)]);
const session = z.object({
  id: z.string().min(1).max(200),
  date: z.union([z.string().regex(/^[1-9]\d{0,3}$/), z.number().int().min(1).max(1400)]).transform(String),
  week: z.number().int().min(1).max(200), phase: z.string().min(1).max(50),
  type: z.string().min(1).max(100), duration: z.number().min(0).max(1440),
  exercise: z.string().max(200), protocol: z.string().max(10000), notes: z.string().max(5000),
  tags: z.array(z.string().max(50)).max(20).optional(),
  sessionSnapshot: sessionSnapshotSchema.nullable().optional(),
}).passthrough();
const nutrition = z.object({
  targetType: z.enum(['static','dynamic']),
  calories: z.number().int().min(0).max(99999), protein: z.number().min(0).max(9999),
  carbs: z.number().min(0).max(9999), fat: z.number().min(0).max(9999),
  tdeeOffset: z.number().int().min(-2000).max(2000), proteinPerLb: z.number().min(0).max(3),
  carbPercentage: z.number().min(0).max(100),
});
export const publishPayloadSchema = z.object({
  name: z.string().trim().min(1).max(200), description: z.string().max(1000).default(''),
  sessions: z.array(session).min(1).max(10000), weekCount: z.number().int().min(1).max(200),
  startDate: z.string().max(10).optional(), publishMode: z.enum(['create_new','update_current']).default('create_new'),
  requestId: z.uuid().optional(), loadedDeviceProgramId: identifier.optional(), loadedDeviceRevision: z.string().max(100).optional(),
  loadedDeviceSessionIdentityByBuilderSessionId: z.record(z.string(),z.object({originalPlanSessionId:identifier,originalPlannedWorkoutId:identifier.nullable().optional()})).optional(),
  nutritionTargets: z.record(z.string().regex(/^[1-9]\d{0,3}$/),nutrition).optional(),
  exerciseSelectionsBySession: z.record(z.string(),z.array(z.object({lineIndex:z.number().int().min(0).max(1000),sourceType:z.enum(['official','user']),sourceId:z.string().min(1).max(200)}).passthrough()).max(1000)).optional(),
}).strict();
