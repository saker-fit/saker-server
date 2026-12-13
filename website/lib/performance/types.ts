import type {
  ActivityHistoryDistanceUnit,
  ActivityHistoryItem,
} from "@/lib/activities/activity-history-data";
import type { WeightUnit } from "@/lib/plans/weightUnits";

export const sakerAttributeKeys = [
  "speed",
  "stamina",
  "strength",
  "power",
  "work_capacity",
  "discipline",
] as const;

export type SakerAttributeKey = (typeof sakerAttributeKeys)[number];

export type AttributeConfidence =
  | "insufficient"
  | "low"
  | "medium"
  | "high";

export type EvidenceClass =
  | "verified"
  | "device"
  | "saker_recorded"
  | "manual"
  | "edited";

export type PerformanceSection =
  | "overview"
  | "running"
  | "strength"
  | "hybrid"
  | "records"
  | "challenges"
  | "badges"
  | "passport";

export type AthleteAttribute = {
  key: SakerAttributeKey;
  label: string;
  description: string;
  score: number | null;
  delta90d: number | null;
  confidence: AttributeConfidence;
  strongestArea: string | null;
  limiter: string | null;
  evidenceCount: number;
  updatedAt: string;
};

export type AthleteRecordScope = "all_time" | "current_block" | "recent";
export type AthleteRecordDiscipline = "running" | "strength" | "hybrid";

export type AthleteRecord = {
  id: string;
  scope: AthleteRecordScope;
  discipline: AthleteRecordDiscipline;
  label: string;
  value: string;
  rawValue: number;
  unit: string;
  achievedAt: string;
  evidence: EvidenceClass;
  sourceActivityId: string | null;
  nearRecord: boolean;
};

export type TrendPoint = {
  date: string;
  value: number;
};

export type RunningBestEffort = {
  key: "short" | "mile" | "five_k" | "ten_k" | "longest";
  label: string;
  durationSeconds: number | null;
  distanceMeters: number;
  paceSecondsPerUnit: number | null;
  achievedAt: string | null;
  evidence: EvidenceClass | null;
  estimated: boolean;
};

export type RaceEstimate = {
  distanceLabel: string;
  distanceMeters: number;
  durationSeconds: number;
  sourceLabel: string;
};

export type RunningPerformance = {
  weeklyDistance: TrendPoint[];
  monthlyDistance: TrendPoint[];
  bestEfforts: RunningBestEffort[];
  raceEstimates: RaceEstimate[];
  aerobicEfficiency: TrendPoint[];
  longestRunMeters: number | null;
  averagePaceSecondsPerUnit: number | null;
  distanceUnit: ActivityHistoryDistanceUnit;
};

export type StrengthPattern =
  | "Squat"
  | "Hinge"
  | "Push"
  | "Pull"
  | "Other";

export type StrengthPatternScore = {
  pattern: StrengthPattern;
  estimatedOneRepMaxKg: number | null;
  relativeToBodyweight: number | null;
  completedSets: number;
  lastExposedAt: string | null;
  gapDays: number | null;
};

export type StrengthPerformance = {
  patterns: StrengthPatternScore[];
  volumeByWeekKg: TrendPoint[];
  completedSets: number;
  estimatedOneRepMaxKg: number | null;
  bodyweightKg: number | null;
  weightUnit: WeightUnit;
};

export type ConcurrentTrainingFlag = {
  id: string;
  title: string;
  description: string;
  tone: "neutral" | "watch";
};

export type HybridPerformance = {
  runningMinutes90d: number;
  strengthMinutes90d: number;
  workCapacityTrend: TrendPoint[];
  weakestAttribute: SakerAttributeKey | null;
  goalAlignmentLabel: string;
  balancePercentRunning: number | null;
  flags: ConcurrentTrainingFlag[];
};

export type PersonalTrialPreview = {
  weekStart: string;
  weekEnd: string;
  templateKey:
    | "plan_adherence"
    | "aerobic_consistency"
    | "movement_exposure";
  title: string;
  description: string;
  metricLabel: string;
  currentValue: number;
  baselineValue: number | null;
  targetValue: number | null;
  progressPercent: number | null;
  status: "establishing_baseline" | "active" | "complete";
  capped: boolean;
};

export type PerformanceProfile = {
  displayName: string;
  timezone: string;
  distanceUnit: ActivityHistoryDistanceUnit;
  weightUnit: WeightUnit;
};

export type PerformanceOverview = {
  activeBlockName: string | null;
  activeBlockStartedAt: string | null;
  weeklyDurationMinutes: number;
  weeklyRunDistanceMeters: number;
  weeklyCompletedSets: number;
  planCompletionPercent: number | null;
  recentImprovements: AthleteAttribute[];
  currentLimiter: string | null;
};

export type PerformancePageData = {
  generatedAt: string;
  scoringVersion: string;
  source: "derived" | "live" | "empty";
  profile: PerformanceProfile;
  overview: PerformanceOverview;
  attributes: AthleteAttribute[];
  running: RunningPerformance;
  strength: StrengthPerformance;
  hybrid: HybridPerformance;
  records: AthleteRecord[];
  trial: PersonalTrialPreview;
  activities: ActivityHistoryItem[];
  excludedActivityIds: string[];
};

export type AthleteCardExportOptions = {
  includeExactPerformances: boolean;
  includeHeartRate: boolean;
  includeBodyweight: boolean;
  /** Saker Level and title; ignored when progression is unavailable. */
  includeLevel?: boolean;
};
