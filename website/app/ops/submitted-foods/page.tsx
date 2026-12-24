import Link from "next/link";
import { CircleCheck } from "lucide-react";

import { ActionButton, ActionForm } from "@/app/ops/_components/action-form";
import PageHeader from "@/app/ops/_components/page-header";
import { Panel, ago, formatUtc } from "@/app/ops/_components/status";
import { decideSubmittedFoodAction } from "@/app/ops/submitted-foods/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { loadSubmittedFoods, perServing, type ServingNumbers, type SubmittedFood } from "@/lib/admin/submitted-foods";

export const metadata = { title: "Submitted foods" };
export const dynamic = "force-dynamic";

const amount = (value: number | null, unit: string) =>
  value === null ? "–" : `${value.toLocaleString("en-US", { maximumFractionDigits: unit === "kcal" ? 0 : 1 })} ${unit}`;

function NumbersRow({ label, numbers }: { label: string; numbers: ServingNumbers }) {
  return (
    <tr>
      <th scope="row" className="py-2 pr-2 sm:pr-4 break-words text-left font-medium text-slate-300">{label}</th>
      <td className="py-2 pr-2 sm:pr-4 text-white">{amount(numbers.calories, "kcal")}</td>
      <td className="py-2 pr-2 sm:pr-4 text-white">{amount(numbers.protein, "g")}</td>
      <td className="py-2 pr-2 sm:pr-4 text-white">{amount(numbers.carbs, "g")}</td>
      <td className="py-2 text-white">{amount(numbers.fat, "g")}</td>
    </tr>
  );
}

function FoodRow({ food }: { food: SubmittedFood }) {
  const serving = perServing(food);
  const servingLabel = food.serving_description ?? `${food.serving_size_g} g`;
  const weight = `${food.serving_size_g} g`;
  return (
    <li className="rounded-xl border border-border-dark bg-background-dark/60 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="break-words text-base font-semibold text-white">{food.name}</h3>
        <p className="text-xs text-slate-400">Sent {ago(food.created_at) ?? formatUtc(food.created_at)}</p>
      </div>
      <p className="mt-1 break-words text-sm text-slate-300">{[food.brand, food.barcode].filter(Boolean).join(" · ")}</p>
      <div className="mt-3">
        <table className="w-full max-w-2xl table-fixed text-xs sm:text-sm">
          <thead className="text-left text-[11px] text-slate-400 sm:uppercase sm:tracking-[0.2em]">
            <tr>
              <td className="w-[28%]" />
              <th scope="col" className="w-[22%] pb-1 pr-2 font-bold sm:pr-4">Calories</th>
              <th scope="col" className="pb-1 pr-2 font-bold sm:pr-4">Protein</th>
              <th scope="col" className="pb-1 pr-2 font-bold sm:pr-4">Carbs</th>
              <th scope="col" className="pb-1 font-bold">Fat</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-dark">
            {serving ? (
              <NumbersRow label={servingLabel.includes(weight) ? servingLabel : `${servingLabel} (${weight})`} numbers={serving} />
            ) : null}
            <NumbersRow
              label="100 g"
              numbers={{ calories: food.calories_100g, protein: food.protein_100g, carbs: food.carbs_100g, fat: food.fat_100g }}
            />
          </tbody>
        </table>
      </div>
      {serving ? null : (
        <p className="mt-2 text-sm text-amber-200">
          No serving weight was given{food.serving_description ? ` (only "${food.serving_description}")` : ""}, so these may be the numbers for
          one serving, not for 100 g. Check the label and fix them before you approve.
        </p>
      )}
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
        <a
          href={`https://www.google.com/search?q=${encodeURIComponent([food.barcode, food.brand, food.name].filter(Boolean).join(" "))}`}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="hover:text-primary"
        >
          Look up the label
        </a>
        <Link href={`/ops/flagged-foods/${encodeURIComponent(food.barcode)}`} className="hover:text-primary">
          Fix the numbers
        </Link>
        {food.created_by ? (
          <Link href={`/ops/accounts/${food.created_by}`} className="hover:text-primary">
            Sender&apos;s account
          </Link>
        ) : null}
      </p>
      <ActionForm action={decideSubmittedFoodAction} hidden={{ barcode: food.barcode, last_synced: food.last_synced }} className="mt-4">
        <div className="flex flex-wrap gap-2">
          <ActionButton name="decision" value="approve" tone="primary" label="Approve" pendingLabel="Approving…" />
          <ActionButton name="decision" value="decline" tone="danger" label="Decline" pendingLabel="Declining…" />
        </div>
      </ActionForm>
    </li>
  );
}

export default async function SubmittedFoodsPage() {
  await requireAdminPage("/ops/submitted-foods");
  const result = await loadSubmittedFoods().catch(() => null);

  return (
    <>
      <PageHeader
        eyebrow="Moderation"
        title="Submitted foods"
        description="Foods people typed in and sent to Saker for review. Compare the numbers with the label. Approving shows the food to everyone. Declining keeps it only in the sender's own foods."
      />
      <Panel title="Waiting for approval" aside={result && result.waiting > 0 ? `${result.waiting.toLocaleString("en-US")} waiting, oldest first` : null}>
        {result === null ? (
          <p role="alert" className="text-sm text-amber-200">The submitted foods could not be loaded. Reload the page to try again.</p>
        ) : result.foods.length === 0 ? (
          <p className="flex items-center gap-3 text-sm text-slate-300">
            <CircleCheck className="size-5 text-emerald-300" aria-hidden="true" /> No foods are waiting.
          </p>
        ) : (
          <>
            <ul className="space-y-4">
              {result.foods.map((food) => (
                <FoodRow key={food.barcode} food={food} />
              ))}
            </ul>
            {result.waiting > result.foods.length ? (
              <p className="mt-4 text-sm text-slate-400">Showing the oldest {result.foods.length}. Decide these and reload to see the rest.</p>
            ) : null}
          </>
        )}
      </Panel>
    </>
  );
}
