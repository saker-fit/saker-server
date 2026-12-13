import assert from "node:assert/strict";
import test from "node:test";

const { buildIndex, literalKeys, scanSource, unknownSelectColumns } = await import("../../scripts/db-drift-core.mjs");
const { parseColumns, parseFunction, tsType } = await import("../../scripts/db-schema.mjs");

const index = buildIndex({
  tables: {
    workouts: "id:int8=,user_id:uuid,name:text,logged_at:timestamptz=,summary:jsonb?",
    workout_exercises: "id:int8=,workout_id:int8,exercise_id:uuid?",
    exercises: "id:uuid=,canonical_name:text",
  },
  functions: {
    is_admin: ["uid uuid|0|boolean|a"],
    get_snapshot: ["p_range text|1|jsonb|a", "p_range text, p_user uuid|0|jsonb|s"],
    legacy: ["text|0|void|a"],
  },
});

const keys = (source: string) => scanSource(index, source).findings.map((finding: { key: string }) => finding.key);

test("reads the snapshot's compact column and function strings", () => {
  assert.deepEqual(parseColumns("id:int8=,note:text?,tags:_text?="), [
    { name: "id", type: "int8", nullable: false, hasDefault: true },
    { name: "note", type: "text", nullable: true, hasDefault: false },
    { name: "tags", type: "_text", nullable: true, hasDefault: true },
  ]);
  assert.deepEqual(parseFunction("p_user uuid, p_from timestamp with time zone, p_limit integer|1|setof jsonb|s"), {
    args: [
      { name: "p_user", type: "uuid", optional: false },
      { name: "p_from", type: "timestamp with time zone", optional: false },
      { name: "p_limit", type: "integer", optional: true },
    ],
    returns: "setof jsonb",
    role: "service",
  });
  // A type of several words is not mistaken for a named argument.
  assert.deepEqual(parseFunction("double precision|0|void|a").args, [{ name: null, type: "double precision", optional: false }]);
  assert.throws(() => parseColumns("bad name:text"));
  assert.equal(tsType("_int4", {}), "number[]");
  assert.equal(tsType("mood", { mood: "ok|bad" }), '"ok" | "bad"');
  assert.equal(tsType("geometry", {}), "unknown");
});

test("checks the columns of a select, including aliases, casts, paths and embedded tables", () => {
  assert.deepEqual(unknownSelectColumns(index, "workouts", "id, name, logged_at"), []);
  assert.deepEqual(unknownSelectColumns(index, "workouts", "*, title:name, logged_at::date, summary->>distance"), []);
  assert.deepEqual(unknownSelectColumns(index, "workouts", "id, duration"), ["workouts.duration"]);
  assert.deepEqual(
    unknownSelectColumns(index, "workouts", "id, workout_exercises(id, reps, lift:exercises!inner(canonical_name, slug))"),
    ["workout_exercises.reps", "exercises.slug"],
  );
  // A relation that is not a table name (a foreign-key hint, an aggregate) is left unchecked.
  assert.deepEqual(unknownSelectColumns(index, "workouts", "id, fk_owner(anything), count()"), []);
});

test("finds unknown tables, columns, functions and arguments in source text", () => {
  assert.deepEqual(keys(`const { data } = await client.from("workouts").select("id, name").eq("user_id", id).order("logged_at");`), []);
  assert.deepEqual(keys(`await client.from('workout').select('id');`), ["table:workout"]);
  assert.deepEqual(keys(`await client\n  .from("workouts")\n  .select("id, nme")\n  .gte("loged_at", start);`), ["column:workouts.nme", "column:workouts.loged_at"]);
  assert.deepEqual(keys(`await supabase.rpc("is_admin", { uid: user.id });`), []);
  assert.deepEqual(keys(`await supabase.rpc(\n  "is_admn",\n  { uid });`), ["function:is_admn"]);
  assert.deepEqual(keys(`await supabase.rpc("is_admin", { user_id: user.id, uid });`), ["argument:is_admin.user_id"]);
  // Any overload's argument is accepted.
  assert.deepEqual(keys(`await supabase.rpc("get_snapshot", { p_range: "90d", p_user: { id: nested } });`), []);
});

test("does not guess where it cannot see", () => {
  // Not database reads.
  assert.deepEqual(keys(`Array.from("abc"); Buffer.from("workout"); await supabase.storage.from("avatars").upload(path, file);`), []);
  assert.deepEqual(keys(`await supabase\n  .storage\n  .from("post_images")\n  .list();`), []);
  // Names held in variables, spread arguments, and a function with unnamed arguments.
  assert.deepEqual(keys(`await client.from(table).select(columns); await client.rpc(name, args);`), []);
  assert.deepEqual(keys(`await supabase.rpc("is_admin", { ...args, extra: 1 });`), []);
  assert.deepEqual(keys(`await supabase.rpc("legacy", { anything: 1 });`), []);
  // One query's filters are not charged to the next statement or the next query.
  assert.deepEqual(keys(`const a = await client.from("exercises").select("id");\nrows.sort().eq("nope", 1);`), []);
  assert.deepEqual(keys(`await Promise.all([client.from("exercises").select("id"), client.from("workouts").select("id").eq("name", "x")]);`), []);
  // A query on a table chosen at run time ends the previous query, and its own filters are not checked.
  assert.deepEqual(keys(`await Promise.all([client.from("exercises").select("id"), fromTableByName(client, table).select(time).eq("user_id", id)]);`), []);
  // A helper call with a literal name is checked like the plain call.
  assert.deepEqual(keys(`await fromTableByName(client, "workouts").select("id, nme").eq(column, id);`), ["column:workouts.nme"]);
  assert.deepEqual(keys(`await rpcByName(client, "is_admn", args);`), ["function:is_admn"]);
  // A filter on an embedded table is named with a dot and left alone.
  assert.deepEqual(keys(`await client.from("workouts").select("id, exercises(canonical_name)").eq("exercises.canonical_name", "x");`), []);
});

test("lists only keys written directly in an object literal", () => {
  assert.deepEqual(literalKeys(`{ a: 1, b, "c": fn({ inner: 1 }), d: [x, y] }`), ["a", "b", "c", "d"]);
  assert.equal(literalKeys(`{ ...rest, a: 1 }`), null);
  assert.equal(literalKeys(`{ [key]: 1 }`), null);
});
