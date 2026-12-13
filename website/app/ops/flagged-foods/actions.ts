"use server";

import { runAdminMutation } from "@/lib/admin/mutate";

function toJsonPayload(values: Record<string, unknown>): { [key: string]: any } {
  return JSON.parse(JSON.stringify(values));
}

/* ------------------------------------------------------------------ */
/*  Toggle food_cache.is_verified                                     */
/* ------------------------------------------------------------------ */

export async function setFoodVerifiedAction(formData: FormData) {
  const barcode = String(formData.get("barcode") ?? "");
  const verified = formData.get("is_verified") === "true";

  await runAdminMutation({
    action: verified ? "verify_food" : "unverify_food",
    targetTable: "food_cache",
    revalidatePaths: ["/ops/flagged-foods", `/ops/flagged-foods/${encodeURIComponent(barcode)}`],
    mutate: async ({ supabase }) => {
      const { data, error } = await supabase
        .from("food_cache")
        .update({ is_verified: verified })
        .eq("barcode", barcode)
        .select("barcode")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: barcode,
        payload: { is_verified: verified },
      };
    },
  });
}

/* ------------------------------------------------------------------ */
/*  Update food_cache nutritional data / details                      */
/* ------------------------------------------------------------------ */

export async function updateFoodCacheAction(formData: FormData) {
  const barcode = String(formData.get("barcode") ?? "");

  const fields: Record<string, unknown> = {};

  const textKeys = ["name", "brand", "image_url", "nutriscore_grade", "serving_description"] as const;
  for (const key of textKeys) {
    const val = formData.get(key);
    if (val !== null) {
      fields[key] = String(val) || null;
    }
  }
  // name is required
  if (fields.name === null) {
    throw new Error("Food name is required");
  }

  const numKeys = [
    "calories_100g",
    "protein_100g",
    "carbs_100g",
    "fat_100g",
    "fiber_100g",
    "sodium_100g",
    "potassium_100g",
    "iron_100g",
    "calcium_100g",
    "serving_size_g",
    "sugar_100g",
    "added_sugar_100g",
    "magnesium_100g",
    "vitamin_d_100g",
    "vitamin_b12_100g",
  ] as const;

  for (const key of numKeys) {
    const val = formData.get(key);
    if (val !== null) {
      const str = String(val).trim();
      fields[key] = str === "" ? null : Number(str);
    }
  }

  const novaVal = formData.get("nova_group");
  if (novaVal !== null) {
    const str = String(novaVal).trim();
    fields["nova_group"] = str === "" ? null : Number(str);
  }

  await runAdminMutation({
    action: "update_food_cache",
    targetTable: "food_cache",
    revalidatePaths: ["/ops/flagged-foods", `/ops/flagged-foods/${encodeURIComponent(barcode)}`],
    mutate: async ({ supabase }) => {
      const { data, error } = await supabase
        .from("food_cache")
        .update(fields)
        .eq("barcode", barcode)
        .select("barcode")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: barcode,
        payload: toJsonPayload(fields),
      };
    },
  });
}

/* ------------------------------------------------------------------ */
/*  Set review status (open / resolved / ignored)                     */
/* ------------------------------------------------------------------ */

export async function setFlagReviewStatusAction(formData: FormData) {
  const barcode = String(formData.get("barcode") ?? "");
  const status = String(formData.get("status") ?? "open");
  const notes = String(formData.get("notes") ?? "").trim() || null;

  if (!["open", "resolved", "ignored"].includes(status)) {
    throw new Error(`Invalid review status: ${status}`);
  }

  await runAdminMutation({
    action: "set_flag_review_status",
    targetTable: "food_flag_reviews",
    revalidatePaths: ["/ops", "/ops/flagged-foods", `/ops/flagged-foods/${encodeURIComponent(barcode)}`],
    mutate: async ({ supabase, adminUserId }) => {
      // Upsert the review row
      const { data, error } = await supabase
        .from("food_flag_reviews")
        .upsert(
          {
            barcode,
            status,
            reviewed_by: adminUserId,
            reviewed_at: new Date().toISOString(),
            notes,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "barcode" },
        )
        .select("barcode")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: barcode,
        payload: { status, notes },
      };
    },
  });
}
