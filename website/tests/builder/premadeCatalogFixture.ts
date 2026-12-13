import fs from "node:fs";

type CatalogExerciseRow = {
  id: string;
  canonical_name: string;
  variation?: string | null;
  position?: string | null;
  grip?: string | null;
  equipment?: string | null;
  search_aliases?: string[] | null;
};

const catalogFixturePath = new URL("../hevy/fixtures/catalogExercises.json", import.meta.url);

const LIVE_PREMADE_ROW_OVERRIDES: Record<
  string,
  Pick<CatalogExerciseRow, "position" | "grip">
> = {
  "0eb96d36-eafd-4bad-9b4a-cd86a4b5e6ef": { position: "Seated", grip: null },
  "bfa1261d-adbd-41aa-8dbe-93c5e012e57d": { position: "Supine", grip: "Overhand" },
  "e8419ecc-7f67-43ed-b6b6-d6ac0a1a1133": { position: "Supine", grip: "Neutral" },
  "e64cce87-d387-45e1-9226-54dc7e399d92": { position: "Supine", grip: "Neutral" },
  "af10fceb-234f-4f07-aa7c-c69e1dd8c652": { position: "Seated", grip: null },
  "cd16ec09-cd00-455b-a700-4bd8d73c06e4": { position: null, grip: "Mixed" },
  "e5dabd42-bc3a-425a-8a0d-9ee74058fb1e": { position: "Supine", grip: null },
  "2a629fcf-3534-4fb8-b5cb-d7c1476a6f54": { position: "Standing", grip: "Neutral" },
  "71e0e3c3-6a43-4d63-95d1-9d499c5a225c": { position: "Standing", grip: null },
  "687e89b5-ca2d-4a4c-bd31-ae760708fa3e": { position: "Prone", grip: null },
  "d30691dd-e476-4d0e-817c-4632a1fb8ebf": { position: "Standing", grip: null },
  "54b3ddc9-52c9-46a5-baa4-55fcf62e8850": { position: "Seated", grip: "Neutral" },
};

export function loadLivePremadeCatalogRows(): CatalogExerciseRow[] {
  const rows = JSON.parse(fs.readFileSync(catalogFixturePath, "utf8")) as CatalogExerciseRow[];

  return rows.map((row) => {
    const override = LIVE_PREMADE_ROW_OVERRIDES[row.id];
    return override ? { ...row, ...override } : row;
  });
}
