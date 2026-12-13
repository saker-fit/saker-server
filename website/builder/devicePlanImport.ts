import { supabase } from './supabaseClient.ts';
import { loadPlanFromSupabase, type LoadedPlanFromSupabaseResult } from './loadFromDevice.ts';
import type { BuilderImportResult } from './store.ts';

export interface LoadDevicePlanIntoBuilderResult {
    loadedPlan: LoadedPlanFromSupabaseResult;
    importResult: BuilderImportResult;
}

export async function loadDevicePlanIntoBuilder(input: {
    importSakerJSON: (
        jsonStr: string,
        startDate?: string,
        planTimezone?: string | null,
        loadedDeviceMetadata?: LoadedPlanFromSupabaseResult['loadedDeviceMetadata'] | null,
    ) => Promise<BuilderImportResult>;
    client?: any;
    browserTimeZone?: string | null;
    canImport?: () => boolean;
}): Promise<LoadDevicePlanIntoBuilderResult> {
    const loadedPlan = await loadPlanFromSupabase(input.client ?? supabase, {
        browserTimeZone: input.browserTimeZone,
    });

    if (input.canImport && !input.canImport()) {
        return {
            loadedPlan,
            importResult: {
                status: 'error',
                error: 'Device plan load skipped because the builder is no longer empty.',
            },
        };
    }

    const importResult = await input.importSakerJSON(
        JSON.stringify(loadedPlan.plan),
        loadedPlan.plan.startDate,
        loadedPlan.effectiveTimezone,
        loadedPlan.loadedDeviceMetadata,
    );

    return { loadedPlan, importResult };
}
