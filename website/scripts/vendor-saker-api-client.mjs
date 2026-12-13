// Refresh vendor/api-client from a commit of saker-fit/saker-server.
//
//   node scripts/vendor-saker-api-client.mjs <path to a sakerpro-android clone> <commit>
//
// The files are read with `git show`, so the clone's working tree does not
// matter and nothing in it is changed. The commit must be on that repository's
// main branch. After running this, review the diff, then set the same commit in
// scripts/build-saker-api-client.mjs: the build refuses a snapshot whose commit
// it has not been told about, so a re-vendor is always a deliberate two-step.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [repo, commit] = process.argv.slice(2);
if (!repo || !/^[0-9a-f]{40}$/.test(commit ?? "")) {
  console.error("Usage: node scripts/vendor-saker-api-client.mjs <sakerpro-android clone> <40-character commit>");
  process.exit(2);
}

const git = (...args) => execFileSync("git", ["-C", repo, ...args], { maxBuffer: 64 * 1024 * 1024 });
try {
  git("merge-base", "--is-ancestor", commit, "origin/main");
} catch {
  console.error("That commit is not on origin/main of the clone. Fetch first, and vendor only from main.");
  process.exit(1);
}

const root = "vendor/api-client";
const provenancePath = root + "/provenance.json";
const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));

// Where each vendored file lives upstream. The file list itself is fixed by
// provenance.json; a new upstream file is added there by hand, on purpose.
const upstream = (file) =>
  file === root + "/tsconfig.json" ? "server/saker-api/tsconfig.json" : file.replace(root + "/client/", "server/saker-api/client/");

const sources = git("ls-tree", "-r", "--name-only", commit, "server/saker-api/client/src").toString().split("\n").filter(Boolean);
const known = new Set(Object.keys(provenance.files).map(upstream));
const unknown = sources.filter((source) => !known.has(source));
if (unknown.length) {
  console.error("Upstream has client sources this snapshot does not list:\n  " + unknown.join("\n  "));
  console.error("Add them to " + provenancePath + " after reviewing them, then run this again.");
  process.exit(1);
}

const changed = [];
for (const file of Object.keys(provenance.files)) {
  const content = git("show", `${commit}:${upstream(file)}`);
  const hash = createHash("sha256").update(content).digest("hex");
  if (hash !== provenance.files[file]) {
    writeFileSync(file, content);
    provenance.files[file] = hash;
    changed.push(file);
  }
}
provenance.commit = commit;
writeFileSync(provenancePath, JSON.stringify(provenance, null, 2) + "\n");

console.log(changed.length ? "Updated:\n  " + changed.join("\n  ") : "No file changed.");
console.log("Now set this commit in scripts/build-saker-api-client.mjs and run `npm run build:api-client`.");
