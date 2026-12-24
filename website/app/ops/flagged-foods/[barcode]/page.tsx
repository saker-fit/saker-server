import Link from "next/link";

import FilterBar from "@/app/ops/_components/filter-bar";
import OpsPagination from "@/app/ops/_components/pagination";
import { opsPage, OPS_PAGE_SIZE } from "@/lib/admin/pagination";
import FormField from "@/app/ops/_components/form-field";
import SubmitButton from "@/app/ops/_components/form-state";
import {
  setFlagReviewStatusAction,
  setFoodVerifiedAction,
  updateFoodCacheAction,
} from "@/app/ops/flagged-foods/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import {
  getFoodCacheByBarcode,
  getFoodFlagReview,
  getFoodFlagsByBarcode,
} from "@/lib/admin/food-flags";

export default async function FlaggedFoodDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ barcode: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { barcode } = await params;
  const decodedBarcode = barcode; // App Router params are already decoded.
  const resolvedSearchParams = await searchParams;
  const page = opsPage(resolvedSearchParams.page);
  await requireAdminPage(`/ops/flagged-foods/${barcode}`);

  const [food, rows, review] = await Promise.all([
    getFoodCacheByBarcode(decodedBarcode),
    getFoodFlagsByBarcode(decodedBarcode, page),
    getFoodFlagReview(decodedBarcode),
  ]);
  const flags = rows.slice(0, OPS_PAGE_SIZE);

  const currentStatus = review?.status ?? "open";

  return (
    <>
      {/* Header */}
      <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-8">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">
          Ops / Flagged Foods
        </p>
        <h1 className="mt-3 font-headline text-3xl font-bold tracking-tight">
          {food?.name ?? "Unknown food"}
        </h1>
        <p className="mt-2 text-xs uppercase tracking-[0.28em] text-builder-muted">
          {decodedBarcode}
          {food?.brand ? ` · ${food.brand}` : ""}
          {food?.is_verified ? " · ✓ verified" : " · unverified"}
        </p>
        <div className="mt-4 flex gap-3">
          <Link
            href="/ops/flagged-foods"
            className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
          >
            Back to Flagged Foods
          </Link>
          {food?.is_manual_contribution && !food.is_verified ? (
            <Link
              href="/ops/submitted-foods"
              className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
            >
              Back to submitted foods
            </Link>
          ) : null}
        </div>
      </section>

      {/* Review Status */}
      <FilterBar
        title="Review Status"
        description="Set the moderation status for this barcode. This does not delete any flags."
      >
        <form action={setFlagReviewStatusAction} className="grid gap-4 md:grid-cols-3">
          <input type="hidden" name="barcode" value={decodedBarcode} />

          <FormField label="Status">
            <select
              name="status"
              defaultValue={currentStatus}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="open">Open</option>
              <option value="resolved">Resolved</option>
              <option value="ignored">Ignored</option>
            </select>
          </FormField>

          <FormField label="Notes" className="md:col-span-2">
            <input
              type="text"
              name="notes"
              placeholder="Optional moderator notes"
              defaultValue={review?.notes ?? ""}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <div className="flex items-end md:col-span-3">
            <SubmitButton idleLabel="Save Review Status" pendingLabel="Saving..." />
          </div>
        </form>
        {review?.reviewed_at && (
          <p className="mt-3 text-xs text-builder-muted">
            Last reviewed: {new Date(review.reviewed_at).toLocaleString()}
            {review.reviewed_by ? ` by ${review.reviewed_by}` : ""}
          </p>
        )}
      </FilterBar>

      {/* Verification Toggle */}
      {food && (
        <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
          <h2 className="text-xl font-semibold">Verification</h2>
          <p className="mt-1 text-sm text-builder-muted">
            Current status:{" "}
            <span className={food.is_verified ? "text-green-400" : "text-yellow-400"}>
              {food.is_verified ? "Verified" : "Unverified"}
            </span>
          </p>
          <form action={setFoodVerifiedAction} className="mt-4">
            <input type="hidden" name="barcode" value={decodedBarcode} />
            <input
              type="hidden"
              name="is_verified"
              value={food.is_verified ? "false" : "true"}
            />
            <SubmitButton
              idleLabel={food.is_verified ? "Mark Unverified" : "Mark Verified"}
              pendingLabel="Updating..."
            />
          </form>
        </section>
      )}

      {/* Edit Cached Food Data */}
      {food && (
        <FilterBar title="Edit Food Data" description="Update cached nutritional information.">
          <form action={updateFoodCacheAction} className="grid gap-4 md:grid-cols-3">
            <input type="hidden" name="barcode" value={decodedBarcode} />

            <FormField label="Name">
              <input
                name="name"
                required
                defaultValue={food.name}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Brand">
              <input
                name="brand"
                defaultValue={food.brand ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Image URL">
              <input
                name="image_url"
                defaultValue={food.image_url ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>

            <FormField label="Calories /100g">
              <input
                name="calories_100g"
                type="number"
                step="any"
                defaultValue={food.calories_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Protein /100g">
              <input
                name="protein_100g"
                type="number"
                step="any"
                defaultValue={food.protein_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Carbs /100g">
              <input
                name="carbs_100g"
                type="number"
                step="any"
                defaultValue={food.carbs_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Fat /100g">
              <input
                name="fat_100g"
                type="number"
                step="any"
                defaultValue={food.fat_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Fiber /100g">
              <input
                name="fiber_100g"
                type="number"
                step="any"
                defaultValue={food.fiber_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Sugar /100g">
              <input
                name="sugar_100g"
                type="number"
                step="any"
                defaultValue={food.sugar_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Added Sugar /100g">
              <input
                name="added_sugar_100g"
                type="number"
                step="any"
                defaultValue={food.added_sugar_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Sodium /100g">
              <input
                name="sodium_100g"
                type="number"
                step="any"
                defaultValue={food.sodium_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Potassium /100g">
              <input
                name="potassium_100g"
                type="number"
                step="any"
                defaultValue={food.potassium_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Iron /100g">
              <input
                name="iron_100g"
                type="number"
                step="any"
                defaultValue={food.iron_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Calcium /100g">
              <input
                name="calcium_100g"
                type="number"
                step="any"
                defaultValue={food.calcium_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Magnesium /100g">
              <input
                name="magnesium_100g"
                type="number"
                step="any"
                defaultValue={food.magnesium_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Vitamin D /100g">
              <input
                name="vitamin_d_100g"
                type="number"
                step="any"
                defaultValue={food.vitamin_d_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Vitamin B12 /100g">
              <input
                name="vitamin_b12_100g"
                type="number"
                step="any"
                defaultValue={food.vitamin_b12_100g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="NOVA Group">
              <select
                name="nova_group"
                defaultValue={food.nova_group ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              >
                <option value="">—</option>
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="3">3</option>
                <option value="4">4</option>
              </select>
            </FormField>
            <FormField label="Nutri-Score">
              <select
                name="nutriscore_grade"
                defaultValue={food.nutriscore_grade ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              >
                <option value="">—</option>
                <option value="a">A</option>
                <option value="b">B</option>
                <option value="c">C</option>
                <option value="d">D</option>
                <option value="e">E</option>
              </select>
            </FormField>
            <FormField label="Serving Size (g)">
              <input
                name="serving_size_g"
                type="number"
                step="any"
                defaultValue={food.serving_size_g ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>
            <FormField label="Serving Description">
              <input
                name="serving_description"
                defaultValue={food.serving_description ?? ""}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
            </FormField>

            <div className="flex items-end md:col-span-3">
              <SubmitButton idleLabel="Save Food Data" pendingLabel="Saving..." />
            </div>
          </form>
        </FilterBar>
      )}

      {!food && (
        <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
          <h2 className="text-xl font-semibold">No cached food record</h2>
          <p className="mt-1 text-sm text-builder-muted">
            This barcode has flags but no entry in the food cache. The food may have been removed or
            never synced.
          </p>
        </section>
      )}

      {/* Flag History */}
      <FilterBar
        title="Flag History"
        description={`Showing ${flags.length} flag entries on page ${page}. Flags are immutable and never deleted.`}
      >
        {flags.length === 0 ? (
          <p className="text-sm text-builder-muted">No flags recorded.</p>
        ) : (
          <div className="space-y-3">
            {flags.map((flag) => (
              <div
                key={flag.id}
                className="rounded-2xl border border-builder-border bg-builder-bg p-4"
              >
                <div className="flex flex-wrap items-center gap-3 text-xs text-builder-muted">
                  <span className="font-mono">{flag.id.slice(0, 8)}</span>
                  <span>·</span>
                  <span>user {flag.user_id.slice(0, 8)}…</span>
                  <span>·</span>
                  <span>{new Date(flag.created_at).toLocaleString()}</span>
                </div>
                <p className="mt-2 text-sm font-semibold text-builder-text">{flag.reason}</p>
                {flag.details && (
                  <p className="mt-1 text-sm text-builder-muted">{flag.details}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </FilterBar>
      <OpsPagination path={`/ops/flagged-foods/${encodeURIComponent(decodedBarcode)}`} params={resolvedSearchParams} page={page} hasMore={rows.length > OPS_PAGE_SIZE} />
    </>
  );
}
