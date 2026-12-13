"use server";

import { runAdminMutation } from "@/lib/admin/mutate";
import { parseEventInstanceForm } from "@/lib/validation/admin";

type EventInstanceValues = ReturnType<typeof parseEventInstanceForm>;
/** The audited admin client that runAdminMutation hands to its callback. */
type AdminClient = Parameters<Parameters<typeof runAdminMutation>[0]["mutate"]>[0]["supabase"];

/**
 * An instance of an official event is that event's sport, whatever the form
 * said. Without a linked event, the sport chosen in the form stands.
 */
async function withOfficialEventSport(
  supabase: AdminClient,
  values: EventInstanceValues,
): Promise<EventInstanceValues> {
  if (!values.official_event_id) return values;
  const { data, error } = await supabase
    .from("official_events")
    .select("sport_key")
    .eq("id", values.official_event_id)
    .maybeSingle();
  if (error) throw error;
  const sportKey = (data as { sport_key?: unknown } | null)?.sport_key;
  if (typeof sportKey !== "string" || !sportKey) throw new Error("The linked official event was not found.");
  return { ...values, sport_key: sportKey };
}

export async function createEventInstanceAction(formData: FormData) {
  const values = parseEventInstanceForm(formData);

  await runAdminMutation({
    action: "create",
    targetTable: "event_instances",
    revalidatePaths: ["/ops", "/ops/instances", "/ops/share-tokens"],
    mutate: async ({ supabase, adminUserId }) => {
      // The database requires a creator and cannot take it from the session
      // here: this client is the service role, for which auth.uid() is empty.
      const row = { ...(await withOfficialEventSport(supabase, values)), created_by_user_id: adminUserId };
      const { data, error } = await supabase
        .from("event_instances")
        .insert(row)
        .select("id")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: data.id,
        payload: row,
      };
    },
  });
}

export async function updateEventInstanceAction(formData: FormData) {
  const id = String(formData.get("id") ?? "");
  const values = parseEventInstanceForm(formData);

  await runAdminMutation({
    action: "update",
    targetTable: "event_instances",
    revalidatePaths: ["/ops", "/ops/instances", "/ops/share-tokens"],
    mutate: async ({ supabase }) => {
      const row = await withOfficialEventSport(supabase, values);
      const { data, error } = await supabase
        .from("event_instances")
        .update(row)
        .eq("id", id)
        .select("id")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: id,
        payload: row,
      };
    },
  });
}

export async function archiveDuplicateInstanceAction(formData: FormData) {
  const id = String(formData.get("id") ?? "");
  const duplicateOf = String(formData.get("duplicate_of_event_instance_id") ?? "").trim();

  await runAdminMutation({
    action: "archive_duplicate",
    targetTable: "event_instances",
    revalidatePaths: ["/ops", "/ops/instances", "/ops/share-tokens"],
    mutate: async ({ supabase }) => {
      const { data, error } = await supabase
        .from("event_instances")
        .update({
          status: "archived",
          duplicate_of_event_instance_id: duplicateOf || null,
        })
        .eq("id", id)
        .select("id")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: id,
        payload: {
          status: "archived",
          duplicate_of_event_instance_id: duplicateOf || null,
        },
      };
    },
  });
}
