import { columnKey, normalizeRecord, parseDay, parseNumber } from '../lib/imports/csv.ts';
import { isFitNotes, parseFitNotes } from '../lib/imports/fitnotes.ts';
import {
    isCronometerBiometrics,
    isCronometerServings,
    isMyFitnessPalExercise,
    isMyFitnessPalMeasurements,
    isMyFitnessPalNutrition,
    isOtherCronometerFile,
    parseCronometerBiometrics,
    parseCronometerServings,
    parseMyFitnessPalMeasurements,
    parseMyFitnessPalNutrition,
    type HistoryFile,
    type NutritionHistoryRow,
    type WeightHistoryRow,
} from '../lib/imports/nutrition-history.ts';

/**
 * CSV Parsers for Hevy, Strong, FitNotes, MacroFactor, Cronometer and
 * MyFitnessPal exports.
 *
 * Each parser returns rows ready for Supabase `insert()`.
 * Auto-detection inspects the header row to pick the right parser.
 */

// ─── Sanitization helpers ───────────────────────────────────────

/** Truncate a string to maxLen, defaulting to fallback if empty */
function safeStr(val: string | undefined, maxLen: number, fallback = ''): string {
    return (val || fallback).substring(0, maxLen);
}

/** Parse a numeric value, returning null if NaN or non-finite */
function safeNum(val: string | undefined): number | null {
    if (!val || !val.trim()) return null;
    const n = Number(val);
    return isFinite(n) ? n : null;
}

// ─── Generic CSV parser ─────────────────────────────────────────

function parseCSVRows(raw: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cur = '';
    let inQuotes = false;
    let cellCount = 0;
    // Strong writes semicolons where a comma is the decimal mark.
    const header = (raw.split(/\r?\n/, 1)[0] ?? '').replace(/"[^"]*"/g, '');
    const separator = header.split(';').length > header.split(',').length ? ';' : ',';

    const pushField = () => {
        if (++cellCount > 2_000_000 || cur.length > 65536) throw new Error('CSV exceeds safe cell limits. Split the export into smaller files.');
        row.push(cur.trim());
        cur = '';
    };

    const pushRow = () => {
        if (rows.length >= 250_000) throw new Error('CSV exceeds 250,000 rows. Split the export into smaller files.');
        if (row.length === 1 && row[0] === '') {
            row = [];
            return;
        }
        rows.push(row);
        row = [];
    };

    for (let i = 0; i < raw.length; i++) {
        if (cur.length > 65536) throw new Error('CSV field exceeds safe limits.');
        const ch = raw[i];

        if (ch === '"') {
            if (inQuotes && raw[i + 1] === '"') {
                cur += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
            continue;
        }

        if (ch === separator && !inQuotes) {
            pushField();
            continue;
        }

        if ((ch === '\n' || ch === '\r') && !inQuotes) {
            pushField();
            pushRow();
            if (ch === '\r' && raw[i + 1] === '\n') {
                i++;
            }
            continue;
        }

        cur += ch;
    }

    if (inQuotes) {
        throw new Error('Malformed CSV: unterminated quoted field near end of file.');
    }

    if (cur.length > 0 || row.length > 0) {
        pushField();
        pushRow();
    }

    return rows;
}

function csvToObjects(raw: string): Record<string, string>[] {
    const rows = parseCSVRows(raw);
    if (rows.length < 2) return [];
    const headers = rows[0];
    return rows.slice(1).map((row, rowIndex) => {
        if (row.length !== headers.length) {
            throw new Error(
                `Malformed CSV row ${rowIndex + 2}: expected ${headers.length} columns but found ${row.length}. ` +
                'The file may have been edited manually or contains broken quoting.',
            );
        }
        const obj: Record<string, string> = {};
        headers.forEach((h, i) => {
            obj[h] = row[i] ?? '';
        });
        return obj;
    });
}

// ─── Source Detection ────────────────────────────────────────────

export type CsvSource = 'hevy' | 'strong' | 'fitnotes' | 'macrofactor' | 'cronometer' | 'myfitnesspal' | 'unknown';

function headerKeys(raw: string): Set<string> {
    try {
        return new Set((parseCSVRows(raw.split(/\r?\n/, 1)[0] ?? '')[0] ?? []).map(columnKey));
    } catch {
        return new Set();
    }
}

export function detectSource(raw: string): CsvSource {
    const firstLine = raw.split(/\r?\n/)[0]?.toLowerCase() ?? '';

    // Hevy: has "exercise_title" and "start_time"
    if (firstLine.includes('exercise_title') && firstLine.includes('start_time')) return 'hevy';

    // Strong: has "Workout Name" and "Exercise Name"
    if (firstLine.includes('workout name') && firstLine.includes('exercise name')) return 'strong';

    // These come before MacroFactor, whose looser check would also claim them.
    const keys = headerKeys(raw);
    if (isCronometerServings(keys) || isCronometerBiometrics(keys) || isOtherCronometerFile(keys)) return 'cronometer';
    if (isMyFitnessPalNutrition(keys) || isMyFitnessPalExercise(keys) || isMyFitnessPalMeasurements(keys)) return 'myfitnesspal';
    if (isFitNotes(keys)) return 'fitnotes';

    // MacroFactor: has "Calories" or "kcal" with food-related cols
    if (
        (firstLine.includes('calories') || firstLine.includes('kcal')) &&
        (firstLine.includes('protein') || firstLine.includes('food'))
    ) return 'macrofactor';

    return 'unknown';
}

// ─── Hevy Parser ─────────────────────────────────────────────────

export interface WorkoutRow {
    /** Unique key built from title + raw start_time for linking exercises */
    _workout_key: string;
    workout_name: string;
    workout_date: string;       // YYYY-MM-DD
    start_time: string | null;  // Full ISO timestamp
    end_time: string | null;    // Full ISO timestamp
    duration_min: number;
    notes: string;
}

export interface WorkoutExerciseRow {
    /** Client-side key to link exercises to their workout */
    _workout_key: string;
    exercise_name: string;
    exercise_notes: string;
    exercise_order: number;
    set_order: number;
    /** Saker's own label: W (warm-up), D (drop set), F (failure) or normal. */
    set_type: string;
    weight_kg: number | null;
    entered_weight: number | null;
    entered_unit: 'kg' | 'lb';
    reps: number | null;
    distance_km: number | null;
    distance_value: number | null;
    distance_unit: 'km' | 'mi' | null;
    duration_seconds: number | null;
    rpe: number | null;
    notes: string;
}

export interface ParsedWorkouts {
    workouts: WorkoutRow[];
    exercises: WorkoutExerciseRow[];
    warnings?: string[];
}

const HEVY_SET_TYPES: Record<string, string> = { warmup: 'W', dropset: 'D', failure: 'F' };

const HEVY_REQUIRED_HEADERS = [
    'title',
    'start_time',
    'end_time',
    'exercise_title',
    'set_index',
    'set_type',
] as const;

function parseHevyDateTime(raw: string): { isoString: string; dateOnly: string } | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    const match = trimmed.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4}),\s*(\d{1,2}):(\d{2})$/);
    const monthMap: Record<string, number> = {
        jan: 0,
        feb: 1,
        mar: 2,
        apr: 3,
        may: 4,
        jun: 5,
        jul: 6,
        aug: 7,
        sep: 8,
        oct: 9,
        nov: 10,
        dec: 11,
    };

    if (match) {
        const [, dayRaw, monthRaw, yearRaw, hourRaw, minuteRaw] = match;
        const monthIndex = monthMap[monthRaw.toLowerCase()];
        if (monthIndex == null) return null;

        const year = Number(yearRaw);
        const month = monthIndex;
        const day = Number(dayRaw);
        const hour = Number(hourRaw);
        const minute = Number(minuteRaw);
        const localDate = new Date(year, month, day, hour, minute, 0, 0);
        if (isNaN(localDate.getTime())) return null;

        return {
            isoString: localDate.toISOString(),
            dateOnly: `${year.toString().padStart(4, '0')}-${(month + 1).toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`,
        };
    }

    const fallback = new Date(trimmed);
    if (isNaN(fallback.getTime())) return null;

    return {
        isoString: fallback.toISOString(),
        dateOnly: `${fallback.getFullYear().toString().padStart(4, '0')}-${(fallback.getMonth() + 1).toString().padStart(2, '0')}-${fallback.getDate().toString().padStart(2, '0')}`,
    };
}

export function parseHevy(raw: string): ParsedWorkouts {
    const rows = csvToObjects(raw);
    if (rows.length === 0) {
        throw new Error('The Hevy export is empty.');
    }

    const headers = Object.keys(rows[0] ?? {});
    const missingHeaders: string[] = HEVY_REQUIRED_HEADERS.filter((header) => !headers.includes(header));
    if (!headers.includes('weight_lbs') && !headers.includes('weight_kg')) {
        missingHeaders.push('weight_lbs|weight_kg');
    }
    if (!headers.includes('distance_miles') && !headers.includes('distance_km')) {
        missingHeaders.push('distance_miles|distance_km');
    }
    if (!headers.includes('duration_seconds')) {
        missingHeaders.push('duration_seconds');
    }
    if (missingHeaders.length > 0) {
        throw new Error(
            `This does not look like a valid Hevy workouts export. Missing required columns: ${missingHeaders.join(', ')}.`,
        );
    }

    const workoutMap = new Map<string, WorkoutRow>();
    const workoutExerciseOrder = new Map<string, number>();
    const workoutLastExerciseSignature = new Map<string, string>();
    const exercises: WorkoutExerciseRow[] = [];
    const warnings: string[] = [];
    const defaultEnteredUnit: 'kg' | 'lb' = headers.includes('weight_lbs') ? 'lb' : 'kg';
    const defaultDistanceUnit: 'km' | 'mi' | null = headers.includes('distance_miles')
        ? 'mi'
        : headers.includes('distance_km')
            ? 'km'
            : null;
    let invalidDateValueCount = 0;
    let missingExerciseTitleCount = 0;
    let timedSetCount = 0;
    let distanceSetCount = 0;

    for (const r of rows) {
        const title = r['title'] || r['workout_name'] || 'Workout';
        const rawStart = r['start_time'] || r['date'] || '';
        const rawEnd = r['end_time'] || '';

        // Build a unique workout key from title + raw start_time (preserves uniqueness across same-name workouts)
        const wKey = `${title}::${rawStart}`;

        if (!workoutMap.has(wKey)) {
            let startISO: string | null = null;
            let endISO: string | null = null;
            let durationMin = 0;
            let dateOnly = '';

            if (rawStart) {
                const parsedStart = parseHevyDateTime(rawStart);
                if (parsedStart) {
                    startISO = parsedStart.isoString;
                    dateOnly = parsedStart.dateOnly;
                } else {
                    invalidDateValueCount += 1;
                }
            }
            if (rawEnd) {
                const parsedEnd = parseHevyDateTime(rawEnd);
                if (parsedEnd) {
                    endISO = parsedEnd.isoString;
                } else {
                    invalidDateValueCount += 1;
                }
            }
            // Compute duration from end_time - start_time if both available
            if (startISO && endISO) {
                durationMin = Math.round((new Date(endISO).getTime() - new Date(startISO).getTime()) / 60000);
            }

            workoutMap.set(wKey, {
                _workout_key: wKey,
                workout_name: safeStr(title, 200),
                workout_date: dateOnly,
                start_time: startISO,
                end_time: endISO,
                duration_min: durationMin,
                notes: safeStr(r['description'] || r['workout_notes'], 2000),
            });
        }

        const exerciseName = safeStr(r['exercise_title'] || r['exercise_name'], 200);
        if (!exerciseName) {
            missingExerciseTitleCount += 1;
            continue;
        }

        const exerciseSignature = `${exerciseName}::${safeStr(r['superset_id'], 50)}::${safeStr(r['exercise_notes'], 1000)}`;
        const lastSignature = workoutLastExerciseSignature.get(wKey);
        if (lastSignature !== exerciseSignature) {
            workoutExerciseOrder.set(wKey, (workoutExerciseOrder.get(wKey) ?? -1) + 1);
            workoutLastExerciseSignature.set(wKey, exerciseSignature);
        }

        // Parse weight: prefer weight_lbs (convert to kg), fallback to weight_kg
        let weightKg: number | null = null;
        let enteredWeight: number | null = null;
        let enteredUnit: 'kg' | 'lb' = defaultEnteredUnit;
        if (r['weight_lbs'] && r['weight_lbs'].trim()) {
            const lbs = safeNum(r['weight_lbs']);
            weightKg = lbs != null ? Number((lbs * 0.453592).toFixed(2)) : null;
            enteredWeight = lbs;
            enteredUnit = 'lb';
        } else if (r['weight_kg'] || r['weight']) {
            enteredWeight = safeNum(r['weight_kg'] || r['weight']);
            weightKg = enteredWeight;
            enteredUnit = 'kg';
        }

        // Parse distance: prefer distance_miles (convert to km), fallback to distance_km
        let distanceKm: number | null = null;
        let distanceValue: number | null = null;
        let distanceUnit: 'km' | 'mi' | null = defaultDistanceUnit;
        if (r['distance_miles'] && r['distance_miles'].trim()) {
            const mi = safeNum(r['distance_miles']);
            distanceKm = mi != null ? Number((mi * 1.60934).toFixed(3)) : null;
            distanceValue = mi;
            distanceUnit = 'mi';
        } else if (r['distance_km'] && r['distance_km'].trim()) {
            distanceKm = safeNum(r['distance_km']);
            distanceValue = distanceKm;
            distanceUnit = 'km';
        }

        const durationSeconds = safeNum(r['duration_seconds']);
        if (durationSeconds != null) timedSetCount += 1;
        if (distanceValue != null) distanceSetCount += 1;

        exercises.push({
            _workout_key: wKey,
            exercise_name: exerciseName,
            exercise_notes: safeStr(r['exercise_notes'], 1000),
            exercise_order: workoutExerciseOrder.get(wKey) ?? 0,
            set_order: safeNum(r['set_order'] || r['set_index']) ?? 0,
            set_type: HEVY_SET_TYPES[r['set_type']?.toLowerCase() ?? ''] ?? 'normal',
            weight_kg: weightKg,
            entered_weight: enteredWeight,
            entered_unit: enteredUnit,
            reps: safeNum(r['reps']),
            distance_km: distanceKm,
            distance_value: distanceValue,
            distance_unit: distanceUnit,
            duration_seconds: durationSeconds,
            rpe: safeNum(r['rpe']),
            notes: safeStr(r['set_comment'] || r['notes'], 1000),
        });
    }

    if (invalidDateValueCount > 0) {
        warnings.push(
            `${invalidDateValueCount} Hevy date value${invalidDateValueCount === 1 ? '' : 's'} could not be parsed exactly.`,
        );
    }
    if (missingExerciseTitleCount > 0) {
        warnings.push(
            `${missingExerciseTitleCount} row${missingExerciseTitleCount === 1 ? '' : 's'} had no exercise title and were skipped.`,
        );
    }
    if (timedSetCount > 0 || distanceSetCount > 0) {
        const metricBits: string[] = [];
        if (timedSetCount > 0) metricBits.push(`${timedSetCount} timed set${timedSetCount === 1 ? '' : 's'}`);
        if (distanceSetCount > 0) metricBits.push(`${distanceSetCount} distance set${distanceSetCount === 1 ? '' : 's'}`);
        warnings.push(
            `This file contains ${metricBits.join(' and ')}. Saker will preserve those values in set notes because structured per-set time/distance import is not supported yet.`,
        );
    }

    return {
        workouts: Array.from(workoutMap.values()),
        exercises,
        warnings,
    };
}

// ─── Strong Parser ───────────────────────────────────────────────

/** Seconds from "1h 5m", "58m", "01:02:00" or "3900". */
function parseStrongDuration(value: string | undefined): number {
    const raw = value?.trim().toLowerCase() ?? '';
    const parts = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?\s*(?:(\d+)\s*s(?:ec)?)?$/.exec(raw);
    if (raw && parts) return Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0);
    const clock = /^(\d+):(\d{2}):(\d{2})$/.exec(raw);
    if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    return Math.max(0, parseNumber(raw) ?? 0);
}

/** Saker's label from a "Set Type" cell ("Warm-up", "Drop Set", "F") or the mark Strong puts in "Set Order". */
function strongSetType(value: string | undefined): string | undefined {
    const type = value?.toLowerCase().replace(/[^a-z]/g, '') ?? '';
    return /^(w|d|f|warmup(set)?|drop(set)?|failure(set)?)$/.test(type) ? type[0]!.toUpperCase() : undefined;
}

/**
 * Strong's CSV. Three layouts are in use: semicolons with the unit in the
 * header ("Weight (kg)"), a "Weight Unit" column, and no unit at all.
 */
export function parseStrong(raw: string): ParsedWorkouts & { needsWeightUnit: boolean } {
    const rows = csvToObjects(raw).map(normalizeRecord);
    const columns = Object.keys(rows[0] ?? {});
    const starting = (name: string) => columns.find((column) => column === name || column.startsWith(`${name} (`)) ?? name;
    const weightColumn = starting('weight');
    const distanceColumn = starting('distance');
    const unitIn = (text: string | undefined): 'kg' | 'lb' | null => {
        const lower = text?.toLowerCase() ?? '';
        return lower.includes('lb') ? 'lb' : lower.includes('kg') ? 'kg' : null;
    };
    const headerUnit = unitIn(weightColumn);
    const headerDistance = /\((.+)\)/.exec(distanceColumn)?.[1];
    // Strong never groups thousands, so a lone comma is the decimal mark: "61,235" is 61.235.
    const amount = (value: string | undefined) => parseNumber(value?.includes('.') ? value : value?.replace(',', '.'));
    const positive = (value: string | undefined) => {
        const number = amount(value);
        return number !== null && number > 0 ? number : null;
    };

    const workoutMap = new Map<string, WorkoutRow>();
    const lastExercise = new Map<string, { name: string; order: number; sets: number }>();
    const exercises: WorkoutExerciseRow[] = [];
    const warnings: string[] = [];
    let needsWeightUnit = false;
    let unreadable = 0;
    let measured = 0;

    for (const r of rows) {
        const order = r['set order']?.trim().toLowerCase() ?? '';
        if (order === 'rest timer' || order === 'note') continue;
        const day = parseDay(r['date']);
        const start = new Date((r['date'] ?? '').trim().replace(' ', 'T'));
        const name = safeStr(r['exercise name'], 200);
        if (!day || isNaN(start.getTime()) || !name) {
            unreadable += 1;
            continue;
        }
        const wKey = `${r['workout name'] || 'Workout'}::${r['date']}`;
        if (!workoutMap.has(wKey)) {
            const seconds = parseStrongDuration(r['duration (sec)'] || r['duration'] || r['workout duration']);
            workoutMap.set(wKey, {
                _workout_key: wKey,
                workout_name: safeStr(r['workout name'], 200, 'Workout'),
                workout_date: day,
                start_time: start.toISOString(),
                end_time: null,
                duration_min: seconds > 86_400 ? 0 : Math.round(seconds / 60),
                notes: '',
            });
        }
        // The note can stand on any row of the workout.
        workoutMap.get(wKey)!.notes ||= safeStr(r['workout notes'], 2000);
        let current = lastExercise.get(wKey);
        if (current?.name !== name) {
            current = { name, order: (current?.order ?? -1) + 1, sets: 0 };
            lastExercise.set(wKey, current);
        }

        const weight = amount(r[weightColumn]);
        const unit = unitIn(r['weight unit']) ?? headerUnit;
        if (weight && !unit) needsWeightUnit = true;
        const distance = positive(r[distanceColumn]);
        const distanceUnit = (r['distance unit'] || headerDistance || 'km').toLowerCase();
        const miles = distanceUnit.startsWith('mi');
        const km = distance === null ? null
            : miles ? distance * 1.609344
                : distanceUnit === 'm' || distanceUnit.startsWith('met') ? distance / 1000 : distance;
        const seconds = positive(r['seconds']);
        if (km !== null || seconds !== null) measured += 1;
        exercises.push({
            _workout_key: wKey,
            exercise_name: name,
            exercise_notes: '',
            exercise_order: current.order,
            set_order: current.sets++,
            set_type: strongSetType(r['set type']) ?? strongSetType(order) ?? 'normal',
            weight_kg: weight === null ? null : unit === 'lb' ? Number((weight * 0.45359237).toFixed(3)) : weight,
            entered_weight: weight,
            entered_unit: unit ?? 'kg',
            reps: positive(r['reps']),
            distance_km: km === null ? null : Number(km.toFixed(4)),
            distance_value: km === null ? null : miles ? distance : Number(km.toFixed(4)),
            distance_unit: km === null ? null : miles ? 'mi' : 'km',
            duration_seconds: seconds,
            rpe: positive(r['rpe']),
            notes: safeStr(r['notes'], 1000),
        });
    }
    if (unreadable) {
        warnings.push(`${unreadable} row${unreadable === 1 ? ' has' : 's have'} no exercise or readable date and will be left out.`);
    }
    if (measured) {
        warnings.push(`${measured} set${measured === 1 ? "'s time or distance is" : "s' time or distance are"} kept in the set's notes.`);
    }

    return {
        workouts: Array.from(workoutMap.values()),
        exercises,
        warnings,
        needsWeightUnit,
    };
}

// ─── MacroFactor Parser ──────────────────────────────────────────

export interface FoodLogRow {
    log_date: string;
    meal_name: string;
    food_name: string;
    calories: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    serving_size: string;
}

/** Excel may hand over a date as its day number. */
function macroFactorDay(value: string | undefined): string {
    const serial = parseNumber(value);
    if (serial !== null && serial >= 61 && serial <= 200_000) {
        return new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000).toISOString().slice(0, 10);
    }
    return parseDay(value) ?? '';
}

export function parseMacroFactor(raw: string): FoodLogRow[] {
    const rows = csvToObjects(raw).map(normalizeRecord);
    const columns = new Set(Object.keys(rows[0] ?? {}));
    // Without the food log, the file has one total for each day.
    const totals = !['food name', 'food', 'food_name', 'description'].some((name) => columns.has(name));
    const parsed = rows.map((r) => ({
        log_date: macroFactorDay(r['date']),
        meal_name: safeStr(r['meal'] || r['meal type'] || r['meal_name'], 200, 'Meal'),
        food_name: totals
            ? 'Day total from MacroFactor'
            : safeStr(r['food name'] || r['food'] || r['food_name'] || r['description'], 200, 'Unknown Food'),
        calories: parseNumber(r['calories (kcal)'] || r['calories'] || r['kcal'] || r['energy (kcal)']) ?? 0,
        protein_g: parseNumber(r['protein (g)'] || r['protein'] || r['protein_g']) ?? 0,
        carbs_g: parseNumber(r['carbs (g)'] || r['carbs'] || r['carbohydrates (g)'] || r['carbohydrates'] || r['carbs_g']) ?? 0,
        fat_g: parseNumber(r['fat (g)'] || r['fat'] || r['fat_g']) ?? 0,
        serving_size: `${r['serving qty'] || r['quantity'] || ''} ${r['serving size'] || r['amount'] || ''}`.trim().slice(0, 200),
    }));
    return totals ? parsed.filter((row) => row.calories > 0) : parsed;
}

// ─── Unified parse entry-point ───────────────────────────────────

export interface ParseResult {
    source: CsvSource;
    fileName: string;
    rowCount: number;
    workouts?: ParsedWorkouts;
    foodLogs?: FoodLogRow[];
    /** Cronometer and MyFitnessPal food. */
    nutrition?: NutritionHistoryRow[];
    weights?: WeightHistoryRow[];
    /** The file's weights have no unit; the person picks one before importing. */
    needsWeightUnit?: boolean;
    warnings?: string[];
    error?: string;
}

const MAX_ROWS = 500_000;

function historyResult(source: CsvSource, fileName: string, data: HistoryFile): ParseResult {
    const rowCount = (data.nutrition?.length ?? 0) + (data.weights?.length ?? 0);
    return { source, fileName, rowCount, ...data, ...(rowCount ? {} : { error: 'This file has no food entries or weigh-ins to import.' }) };
}

/** Several files of one export (a ZIP) as one result; files Saker does not use are named. */
export function mergeResults(fileName: string, results: ParseResult[]): ParseResult {
    const used = results.filter((result) => !result.error);
    const source = used[0]?.source ?? 'unknown';
    if (!used.length || used.some((result) => result.source !== source)) {
        return {
            source: 'unknown', fileName, rowCount: 0,
            error: used.length
                ? 'This ZIP holds exports from more than one app. Unzip it and choose the files one by one.'
                : results[0]?.error ?? 'This ZIP has no CSV file Saker can import.',
        };
    }
    const unused = results.filter((result) => result.error).map((result) => `${result.fileName} was not imported: ${result.error}`);
    if (used.length === 1) return { ...used[0]!, fileName, warnings: [...(used[0]!.warnings ?? []), ...unused] };
    // These apps export one file, so several are separate exports that can overlap or differ in unit.
    if (used.some((result) => result.workouts || result.foodLogs)) {
        return {
            source, fileName, rowCount: 0,
            error: 'This ZIP holds more than one workout or food file. Unzip it and choose the files one by one.',
        };
    }
    return {
        source, fileName,
        rowCount: used.reduce((total, result) => total + result.rowCount, 0),
        nutrition: used.flatMap((result) => result.nutrition ?? []),
        weights: used.flatMap((result) => result.weights ?? []),
        needsWeightUnit: used.some((result) => result.needsWeightUnit),
        warnings: [...used.flatMap((result) => result.warnings ?? []), ...unused],
    };
}

export function parseFile(fileName: string, raw: string): ParseResult {
    const source = detectSource(raw);

    // Pre-flight row count check to prevent memory exhaustion
    const lineCount = raw.split('\n').length;
    if (lineCount > MAX_ROWS) {
        return { source, fileName, rowCount: lineCount, error: `File exceeds ${MAX_ROWS.toLocaleString()} row limit (${lineCount.toLocaleString()} rows). Please trim the file and try again.` };
    }

    try {
        switch (source) {
            case 'hevy': {
                const data = parseHevy(raw);
                return {
                    source,
                    fileName,
                    rowCount: data.exercises.length,
                    workouts: data,
                    warnings: data.warnings,
                };
            }
            case 'strong': {
                const { needsWeightUnit, ...data } = parseStrong(raw);
                return {
                    source, fileName, rowCount: data.exercises.length, workouts: data, needsWeightUnit, warnings: data.warnings,
                    ...(data.exercises.length ? {} : { error: 'This Strong file has no sets to import.' }),
                };
            }
            case 'macrofactor': {
                const data = parseMacroFactor(raw);
                return { source, fileName, rowCount: data.length, foodLogs: data };
            }
            case 'fitnotes': {
                const { needsWeightUnit, ...data } = parseFitNotes(csvToObjects(raw));
                return {
                    source, fileName, rowCount: data.exercises.length, workouts: data, needsWeightUnit, warnings: data.warnings,
                    ...(data.exercises.length ? {} : { error: 'This FitNotes file has no sets to import.' }),
                };
            }
            case 'cronometer': {
                const keys = headerKeys(raw);
                if (isCronometerServings(keys)) return historyResult(source, fileName, parseCronometerServings(csvToObjects(raw)));
                if (isCronometerBiometrics(keys)) return historyResult(source, fileName, parseCronometerBiometrics(csvToObjects(raw)));
                return { source, fileName, rowCount: 0, error: 'Saker imports Cronometer\'s "Food & Recipe Entries" (servings.csv) and "Biometrics" files. Choose one of those.' };
            }
            case 'myfitnesspal': {
                const keys = headerKeys(raw);
                if (isMyFitnessPalNutrition(keys)) return historyResult(source, fileName, parseMyFitnessPalNutrition(csvToObjects(raw)));
                if (isMyFitnessPalMeasurements(keys)) return historyResult(source, fileName, parseMyFitnessPalMeasurements(csvToObjects(raw)));
                return { source, fileName, rowCount: 0, error: 'Saker imports the Nutrition and Measurement files from MyFitnessPal, not the Exercise file.' };
            }
            default:
                return { source: 'unknown', fileName, rowCount: 0, error: 'Saker does not recognize this file. It reads exports from Hevy, Strong, FitNotes, MacroFactor, Cronometer and MyFitnessPal, in English.' };
        }
    } catch (err: any) {
        return { source, fileName, rowCount: 0, error: err.message || 'Failed to parse CSV.' };
    }
}
