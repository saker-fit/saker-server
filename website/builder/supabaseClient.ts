import type { SupabaseClient } from "@supabase/supabase-js";

import { createSupabaseBrowserClient } from "../lib/supabase/browser.ts";

let supabaseClient: SupabaseClient | undefined;

export function getSupabaseClient() {
	if (!supabaseClient) {
		supabaseClient = createSupabaseBrowserClient();
	}

	return supabaseClient;
}

export const supabase = new Proxy({} as SupabaseClient, {
	get(_target, property, receiver) {
		return Reflect.get(getSupabaseClient(), property, receiver);
	},
	set(_target, property, value, receiver) {
		return Reflect.set(getSupabaseClient(), property, value, receiver);
	},
});
