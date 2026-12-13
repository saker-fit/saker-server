"use server";

import { randomUUID } from "node:crypto";

import { getArenaWorldIds } from "@/lib/admin/arena-events";
import { runAdminMutation } from "@/lib/admin/mutate";
import { asJson } from "@/lib/supabase/typed";
import {
  parseArenaEventId,
  parseArenaEventWaveForm,
  parseArenaOfficialEventForm,
  parseArenaWaveId,
} from "@/lib/validation/arena-events";

function toJsonPayload(values: Record<string, unknown>): { [key: string]: any } {
  return JSON.parse(JSON.stringify(values));
}

const ARENA_EVENTS_PATHS = ["/ops", "/ops/arena/events", "/arena"];

export async function createArenaOfficialEventAction(formData: FormData) {
  await runAdminMutation({
    action: "create",
    targetTable: "arena_events",
    revalidatePaths: ARENA_EVENTS_PATHS,
    mutate: async ({ supabase, adminUserId }) => {
      const allowedWorldIds = await getArenaWorldIds(supabase);
      const eventId = randomUUID();
      const createdAt = new Date().toISOString();
      const values = parseArenaOfficialEventForm(formData, {
        allowedWorldIds,
        createdAt,
        eventId,
      });
      const payload = {
        id: eventId,
        owner_user_id: null,
        created_by_user_id: adminUserId,
        is_official: true,
        ...values,
        route_projection: asJson(values.route_projection),
        metadata: {},
        created_at: createdAt,
        updated_at: createdAt,
      };

      const { data, error } = await supabase
        .from("arena_events")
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
}

export async function updateArenaOfficialEventAction(formData: FormData) {
  await runAdminMutation({
    action: "update",
    targetTable: "arena_events",
    revalidatePaths: ARENA_EVENTS_PATHS,
    mutate: async ({ supabase, adminUserId }) => {
      const id = parseArenaEventId(formData);
      const allowedWorldIds = await getArenaWorldIds(supabase);
      const values = parseArenaOfficialEventForm(formData, {
        allowedWorldIds,
        createdAt: new Date().toISOString(),
        eventId: id,
      });
      const payload = {
        ...values,
        route_projection: asJson(values.route_projection),
        ...(values.status === "cancelled" ? { metadata: { cancelled_by_user_id: adminUserId } } : {}),
      };

      const { data, error } = await supabase
        .from("arena_events")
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
}

export async function publishArenaOfficialEventAction(formData: FormData) {
  await runAdminMutation({
    action: "publish",
    targetTable: "arena_events",
    revalidatePaths: ARENA_EVENTS_PATHS,
    mutate: async ({ supabase }) => {
      const id = parseArenaEventId(formData);
      const payload = {
        status: "registration_open",
        visibility: "public_listed",
      };

      const { data, error } = await supabase
        .from("arena_events")
        .update(payload)
        .eq("id", id)
        .select("id")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: id,
        payload,
      };
    },
  });
}

export async function unpublishArenaOfficialEventAction(formData: FormData) {
  await runAdminMutation({
    action: "unpublish",
    targetTable: "arena_events",
    revalidatePaths: ARENA_EVENTS_PATHS,
    mutate: async ({ supabase }) => {
      const id = parseArenaEventId(formData);
      const payload = {
        status: "draft",
        visibility: "private",
      };

      const { data, error } = await supabase
        .from("arena_events")
        .update(payload)
        .eq("id", id)
        .select("id")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: id,
        payload,
      };
    },
  });
}

export async function cancelArenaOfficialEventAction(formData: FormData) {
  await runAdminMutation({
    action: "cancel",
    targetTable: "arena_events",
    revalidatePaths: ARENA_EVENTS_PATHS,
    mutate: async ({ supabase, adminUserId }) => {
      const id = parseArenaEventId(formData);
      const payload = {
        status: "cancelled",
        metadata: {
          cancelled_at: new Date().toISOString(),
          cancelled_by_user_id: adminUserId,
        },
      };

      const { data, error } = await supabase
        .from("arena_events")
        .update(payload)
        .eq("id", id)
        .select("id")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: id,
        payload,
      };
    },
  });
}

export async function createArenaEventWaveAction(formData: FormData) {
  await runAdminMutation({
    action: "create_wave",
    targetTable: "arena_event_waves",
    revalidatePaths: ARENA_EVENTS_PATHS,
    mutate: async ({ supabase }) => {
      const payload = parseArenaEventWaveForm(formData);

      const { data, error } = await supabase
        .from("arena_event_waves")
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
}

export async function updateArenaEventWaveAction(formData: FormData) {
  await runAdminMutation({
    action: "update_wave",
    targetTable: "arena_event_waves",
    revalidatePaths: ARENA_EVENTS_PATHS,
    mutate: async ({ supabase }) => {
      const id = parseArenaWaveId(formData);
      const payload = parseArenaEventWaveForm(formData);

      const { data, error } = await supabase
        .from("arena_event_waves")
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
}
