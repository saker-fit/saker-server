"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import type { PlanDetail, PlanPreview } from "@saker/api-client";
import type { ChangesetPreview } from "@/lib/mcp/contract-api";
import { androidAppIntent } from "@/lib/app-links";
export { androidAppIntent };
type Changeset = ChangesetPreview & { kind: "changeset" };
const DOMAIN_LABELS: Record<string, string> = {
  weight: "Weight",
  water: "Water",
  nutrition: "Nutrition",
  workouts: "Workouts",
  recovery: "Recovery",
  planner: "Training plan",
  programs: "Programs",
};
const words = (value: string) =>
  value.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value, null, 2);
}
/** Field-by-field record snapshot; changed fields are highlighted on the proposed side. */
function Snapshot({
  value,
  other,
  side,
}: {
  value: Record<string, unknown> | null;
  other: Record<string, unknown> | null;
  side: "before" | "after";
}) {
  if (!value)
    return (
      <p className="text-sm text-slate-400">
        {side === "before" ? "Nothing yet (new record)" : "Deleted"}
      </p>
    );
  return (
    <dl className="space-y-2">
      {Object.entries(value).map(([key, field]) => {
        const changed = side === "after" && display(field) !== display(other?.[key]);
        return (
          <div key={key} className={"text-sm" + (changed ? " rounded bg-blue-400/10 px-2 py-1" : "")}>
            <dt className="text-xs text-slate-400">
              {words(key)}
              {changed && <span className="ml-2 text-blue-300">changed</span>}
            </dt>
            <dd className="whitespace-pre-wrap break-words">{display(field)}</dd>
          </div>
        );
      })}
    </dl>
  );
}
const num = (value: unknown, fallback = 0) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const round = (value: number) => Math.round(value * 100) / 100;
/** A new recipe as it will be saved: totals per serving, every ingredient and every step. */
function Recipe({ recipe }: { recipe: Record<string, unknown> }) {
  const servings = num(recipe.servings, 1);
  const ingredients = (Array.isArray(recipe.ingredients) ? recipe.ingredients : [])
    .filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null)
    .map((i) => {
      const quantity = num(i.quantity, 1);
      const unit = text(i.quantity_unit) ?? "serving";
      return {
        name: text(i.food_name) ?? "Ingredient",
        brand: text(i.brand),
        amount: unit === "serving" && quantity !== 1 ? `${round(quantity)} servings` : `${round(quantity)} ${unit}`,
        kcal: num(i.calories) * quantity,
        protein: num(i.protein_g) * quantity,
        carbs: num(i.carbs_g) * quantity,
        fat: num(i.fat_g) * quantity,
      };
    });
  const per = (pick: (i: (typeof ingredients)[number]) => number) =>
    Math.round(ingredients.reduce((sum, i) => sum + pick(i), 0) / (servings > 0 ? servings : 1));
  const steps = (text(recipe.instructions) ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
  const times = [
    num(recipe.prep_time_minutes) > 0 ? `Prep ${num(recipe.prep_time_minutes)} min` : null,
    num(recipe.cook_time_minutes) > 0 ? `Cook ${num(recipe.cook_time_minutes)} min` : null,
  ].filter(Boolean);
  return (
    <div className="rounded-xl bg-blue-400/5 p-4 text-sm" data-testid="recipe-review">
      <h3 className="text-base font-medium">{text(recipe.name) ?? "Recipe"}</h3>
      <p className="mt-1 text-slate-300">
        {round(servings)} {servings === 1 ? "serving" : "servings"} · {per((i) => i.kcal)} kcal per serving · P{" "}
        {per((i) => i.protein)} g · C {per((i) => i.carbs)} g · F {per((i) => i.fat)} g
      </p>
      {times.length > 0 && <p className="mt-1 text-slate-400">{times.join(" · ")}</p>}
      {text(recipe.description) && <p className="mt-2 text-slate-300">{text(recipe.description)}</p>}
      <h4 className="mt-4 text-xs font-semibold uppercase tracking-widest text-slate-400">
        Ingredients ({ingredients.length})
      </h4>
      <ul className="mt-2 space-y-1">
        {ingredients.map((i, index) => (
          <li key={index}>
            {i.amount} {i.name}
            {i.brand ? ` (${i.brand})` : ""} · {Math.round(i.kcal)} kcal
          </li>
        ))}
      </ul>
      {steps.length > 0 && (
        <>
          <h4 className="mt-4 text-xs font-semibold uppercase tracking-widest text-slate-400">Instructions</h4>
          <ol className="mt-2 space-y-1">
            {steps.map((step, index) => (
              <li key={index} className="whitespace-pre-wrap break-words">
                {step}
              </li>
            ))}
          </ol>
        </>
      )}
      <p className="mt-4 text-xs text-slate-400">Saved to Recipes in Saker. Saving a recipe does not log food.</p>
    </div>
  );
}
function ChangesetChanges({ preview }: { preview: Changeset }) {
  return (
    <div className="mt-8 space-y-6">
      {preview.changes.map((change) => (
        <section
          key={change.index}
          className="rounded-2xl border border-white/10 p-6"
        >
          <p className="text-xs font-semibold uppercase tracking-widest text-blue-300">
            {DOMAIN_LABELS[change.domain] ?? change.domain}
          </p>
          <h2 className="mt-1 mb-5 text-lg font-medium">
            {change.index + 1}. {words(change.command)}
            <span className="ml-2 text-sm font-normal text-slate-400">
              {words(change.entity_type)}
            </span>
          </h2>
          {change.after === null && (
            <p className="mb-4 text-sm text-amber-200">
              This record will be deleted.
            </p>
          )}
          {change.command === "create_recipe" && change.after ? (
            <Recipe recipe={change.after} />
          ) : (
          <div className="grid gap-6 sm:grid-cols-2">
            <div>
              <h3 className="mb-4 text-xs font-semibold uppercase tracking-widest text-slate-400">
                Current
              </h3>
              <Snapshot value={change.before} other={change.after} side="before" />
            </div>
            <div className="rounded-xl bg-blue-400/5 p-4">
              <h3 className="mb-4 text-xs font-semibold uppercase tracking-widest text-blue-300">
                Proposed
              </h3>
              <Snapshot value={change.after} other={change.before} side="after" />
            </div>
          </div>
          )}
        </section>
      ))}
    </div>
  );
}
function Workout({ workout }: { workout: PlanDetail | null }) {
  if (!workout) return <p className="text-sm text-slate-400">No workout</p>;
  const fields: [string, string | number | null][] = [
    ["Workout", workout.name],
    ["Type", workout.workout_type],
    ["Date", workout.scheduled_date],
    ["Weekday", workout.day_of_week],
    ["Duration (min)", workout.duration_minutes],
    ["Distance (m)", workout.target_distance_m],
    ["Pace (sec/km)", workout.target_pace_sec_per_km],
    ["Heart rate zone", workout.target_hr_zone],
    ["Notes", workout.notes],
  ];
  return (
    <div className="space-y-4">
      <dl className="space-y-2">
        {fields.map(([label, value]) => (
          <div key={label} className="text-sm">
            <dt className="text-xs text-slate-400">{label}</dt>
            <dd className="whitespace-pre-wrap break-words">{value ?? "—"}</dd>
          </div>
        ))}
      </dl>
      {workout.exercises.length === 0 ? (
        <p className="text-sm text-slate-400">No planned exercises</p>
      ) : (
        workout.exercises.map((e) => (
          <div key={e.id} className="border-t border-white/10 pt-3">
            <h4 className="font-medium">{e.name}</h4>
            <p className="mt-1 text-xs text-slate-400">
              Rest: {e.rest_seconds ?? "—"} sec · Warm-up rest:{" "}
              {e.warmup_rest_seconds ?? "—"} sec
            </p>
            {e.notes && (
              <p className="mt-2 whitespace-pre-wrap text-sm">{e.notes}</p>
            )}
            <ul className="mt-2 space-y-2">
              {e.sets.map((s) => (
                <li key={s.id} className="text-sm">
                  Set {s.set_number}: {s.target_reps} reps ·{" "}
                  {s.target_weight_kg ?? "—"} kg · RPE {s.target_rpe ?? "—"} ·{" "}
                  RIR {s.target_rir ?? "—"} ·{" "}
                  {s.target_duration_seconds ?? "—"} sec ·{" "}
                  {s.set_type ?? "standard"}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </div>
  );
}
/** Some assistant apps open links in an in-app tab that never hands off to App Links; see lib/app-links. */
function OpenInApp() {
  const [intent, setIntent] = useState("");
  useEffect(() => {
    if (/Android/i.test(navigator.userAgent)) setIntent(androidAppIntent(window.location.href));
  }, []);
  if (!intent) return null;
  return (
    <a href={intent} className="mt-4 inline-block rounded-full border border-blue-300/40 px-4 py-2 text-sm text-blue-200">
      Open in the Saker app
    </a>
  );
}
export default function Review({
  preview,
  connectionId,
  assistant,
}: {
  preview: PlanPreview | Changeset;
  connectionId: string;
  assistant: string;
}) {
  const changeset = "kind" in preview && preview.kind === "changeset" ? preview : null;
  const count = changeset ? changeset.changes.length : (preview as PlanPreview).actions.length;
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function approve() {
    setBusy(true);
    setError("");
    let approvalError = "";
    try {
      const response = await fetch("/api/connect-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          connectionId,
          previewId: preview.preview_id,
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        approvalError = typeof result.error === "string" ? result.error.slice(0, 500) : "";
        throw new Error("Approval unavailable");
      }
      setApproved(true);
    } catch {
      setError(approvalError || "Saker may be waking up. Wait a minute and approve again; this change is never saved twice.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="min-h-screen bg-[#080d14] px-6 py-12 text-slate-100">
      <div className="mx-auto max-w-5xl">
        <Link href="/connect-ai" className="text-sm text-blue-300">
          ← Connect AI
        </Link>
        <p className="mt-8 text-sm text-blue-300">Proposed by {assistant}</p>
        <OpenInApp />
        <h1 className="mt-2 text-3xl font-semibold">
          {changeset ? "Review proposed changes" : "Review your plan changes"}
        </h1>
        {changeset?.summary && (
          <p className="mt-4 text-lg text-slate-200">{changeset.summary}</p>
        )}
        <p className="mt-4 text-slate-400">
          Review all {count} proposed changes below. These are the exact
          snapshots captured by this preview; applying it checks that your
          current {changeset ? "records still match" : "plan still matches"}{" "}
          {changeset ? "their versions" : "its revision"}. Nothing changes until
          you approve.
        </p>
        <p className="mt-2 text-sm text-slate-400">
          Preview expires{" "}
          {new Date(preview.expires_at)
            .toISOString()
            .replace("T", " ")
            .replace(".000Z", " UTC")}
          .
        </p>
        {changeset ? <ChangesetChanges preview={changeset} /> : <div className="mt-8 space-y-6">
          {(preview as PlanPreview).actions.map((action, index) => (
            <section
              key={action.id}
              className="rounded-2xl border border-white/10 p-6"
            >
              <h2 className="mb-5 text-lg font-medium">
                {index + 1}.{" "}
                {
                  {
                    move: "Move workout",
                    add: "Add workout",
                    remove: "Remove workout",
                    update: "Update workout",
                    replace_exercises: "Replace planned exercises",
                  }[action.action]
                }
              </h2>
              {(action.action === "remove" ||
                action.action === "replace_exercises") && (
                <p className="mb-4 text-sm text-amber-200">
                  {action.action === "remove"
                    ? "This workout will be removed from your plan."
                    : "The proposed exercise list replaces the entire existing list. Review each exercise and set."}
                </p>
              )}
              <div className="grid gap-6 sm:grid-cols-2">
                <div>
                  <h3 className="mb-4 text-xs font-semibold uppercase tracking-widest text-slate-400">
                    Current
                  </h3>
                  <Workout workout={(preview as PlanPreview).before[index]} />
                </div>
                <div className="rounded-xl bg-blue-400/5 p-4">
                  <h3 className="mb-4 text-xs font-semibold uppercase tracking-widest text-blue-300">
                    Proposed
                  </h3>
                  <Workout workout={(preview as PlanPreview).after[index]} />
                </div>
              </div>
            </section>
          ))}
        </div>}
        <details className="mt-6 text-sm text-slate-400">
          <summary className="cursor-pointer">Exact preview details</summary>
          <pre className="mt-3 max-h-96 overflow-auto rounded-xl border border-white/10 p-4 text-xs">
            {JSON.stringify(preview, null, 2)}
          </pre>
        </details>
        {error && (
          <p role="alert" className="mt-6 text-sm text-amber-200">
            {error}
          </p>
        )}
        <div className="mt-8 rounded-2xl border border-blue-400/20 bg-[#101d2c] p-6">
          {approved ? (
            <div role="status">
              <h2 className="font-semibold text-emerald-300">Approved and saved</h2>
              <p className="mt-2 text-sm text-slate-300">
                These changes are now in your Saker account. Refresh the Saker
                app to see them. You can tell {assistant} they were saved.
              </p>
            </div>
          ) : (
            <>
              <p className="text-sm text-slate-300">
                Approving saves exactly the changes shown here to your Saker
                account. {assistant} cannot substitute other changes.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-5">
                <button
                  disabled={busy}
                  onClick={() => void approve()}
                  className="rounded-xl bg-blue-500 px-6 py-3 text-sm font-semibold hover:bg-blue-400 disabled:opacity-50"
                >
                  {busy ? "Approving…" : "Approve these changes"}
                </button>
                <Link href="/connect-ai" className="text-sm text-slate-300">
                  Cancel
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
