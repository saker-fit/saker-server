"use server";

import { redirect } from "next/navigation";

import { runAdminMutation } from "@/lib/admin/mutate";
import { asJson } from "@/lib/supabase/typed";
import { parseOfficialEventForm } from "@/lib/validation/admin";

function toJsonPayload(values: Record<string, unknown>): { [key: string]: any } {
  return JSON.parse(JSON.stringify(values));
}

function stripUndefined<T extends Record<string, unknown>>(value: T): T {
  const next = { ...value };
  for (const key of Object.keys(next)) {
    if (next[key] === undefined) {
      delete next[key];
    }
  }
  return next;
}

export async function createOfficialEventAction(formData: FormData) {
  const values = parseOfficialEventForm(formData);
  const payload = stripUndefined({ ...values, metadata: asJson(values.metadata) });

  const created = await runAdminMutation({
    action: "create",
    targetTable: "official_events",
    revalidatePaths: ["/ops", "/ops/events", "/ops/events/new", "/ops/instances"],
    mutate: async ({ supabase }) => {
      const { data, error } = await supabase
        .from("official_events")
        .insert(payload)
        .select("id")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: data.id,
        payload: toJsonPayload(payload),
      };
    },
  });

  redirect(`/ops/events/${created.id}`);
}

export async function updateOfficialEventAction(formData: FormData) {
  const id = String(formData.get("id") ?? "");
  const values = parseOfficialEventForm(formData);
  const payload = stripUndefined({ ...values, metadata: asJson(values.metadata) });

  await runAdminMutation({
    action: "update",
    targetTable: "official_events",
    revalidatePaths: ["/ops", "/ops/events", `/ops/events/${id}`, "/ops/instances", "/share"],
    mutate: async ({ supabase }) => {
      const { data, error } = await supabase
        .from("official_events")
        .update(payload)
        .eq("id", id)
        .select("id")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: id,
        payload: toJsonPayload(payload),
      };
    },
  });

  redirect(`/ops/events/${id}`);
}

export async function archiveOfficialEventAction(formData: FormData) {
  const id = String(formData.get("id") ?? "");

  await runAdminMutation({
    action: "archive",
    targetTable: "official_events",
    revalidatePaths: ["/ops", "/ops/events", `/ops/events/${id}`, "/ops/instances"],
    mutate: async ({ supabase }) => {
      const { data, error } = await supabase
        .from("official_events")
        .update({ status: "archived" })
        .eq("id", id)
        .select("id")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: id,
        payload: { status: "archived" },
      };
    },
  });
}
