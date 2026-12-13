import type { Session } from "./types.ts";

type SessionTagInput = Pick<
  Session,
  "type" | "sessionTypeKey" | "sessionTypeLabel" | "workoutFormat" | "sessionIntent"
> & {
  tags?: string[] | null;
};

function cleanTag(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function getCanonicalSessionTags(session: SessionTagInput): string[] {
  const type = session.type.trim().toLowerCase();
  const sessionTypeKey = (session.sessionTypeKey || "").trim().toLowerCase();
  const sessionTypeLabel = (session.sessionTypeLabel || "").trim().toLowerCase();
  const workoutFormat = (session.workoutFormat || "").trim().toLowerCase();
  const tags: string[] = [];

  if (type === "run" || sessionTypeKey.startsWith("run.")) {
    tags.push("run");
  } else if (
    type === "strength"
    || sessionTypeKey.startsWith("strength.")
    || sessionTypeLabel.startsWith("strength:")
    || workoutFormat === "strength_lift"
  ) {
    tags.push("strength");
  } else if (type === "bike" || sessionTypeKey.startsWith("bike.")) {
    tags.push("bike");
  } else if (type === "swim" || sessionTypeKey.startsWith("swim.")) {
    tags.push("swim");
  } else if (type === "ruck" || sessionTypeKey === "hybrid.ruck") {
    tags.push("ruck");
  } else if (type === "mobility" || sessionTypeKey === "recovery.mobility") {
    tags.push("mobility");
  } else if (type === "functional" || sessionTypeKey === "hybrid.functional") {
    tags.push("functional");
  }

  if (
    sessionTypeKey.startsWith("recovery.")
    || sessionTypeLabel.startsWith("recovery:")
    || session.sessionIntent === "recovery_active"
  ) {
    tags.push("recovery");
  }

  return tags;
}

export function normalizeSessionTags(session: SessionTagInput): string[] {
  const tagSet = new Set<string>();

  for (const tag of getCanonicalSessionTags(session)) {
    const cleaned = cleanTag(tag);
    if (cleaned) {
      tagSet.add(cleaned);
    }
  }

  for (const tag of session.tags ?? []) {
    const cleaned = cleanTag(String(tag));
    if (cleaned && cleaned !== "active recovery") {
      tagSet.add(cleaned);
    }
  }

  return [...tagSet];
}
