/**
 * Validates tool input against the contract's JSON Schema subset (object,
 * string, integer, number, boolean, array; required, additionalProperties,
 * length, pattern, enum, bounds and uuid format). Unknown keywords never
 * widen what is accepted: an unsupported `type` fails closed.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DEPTH = 12;

type Schema = Record<string, unknown>;

export function schemaErrors(schema: Schema, value: unknown, path = "input", depth = 0): string[] {
  if (depth > MAX_DEPTH) return [path + " is nested too deeply"];
  const errors: string[] = [];
  const type = schema.type;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errors.push(path + " is not an allowed value");
  switch (type) {
    case undefined:
      break;
    case "object": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) return [path + " must be an object"];
      const record = value as Record<string, unknown>;
      const properties = (schema.properties ?? {}) as Record<string, Schema>;
      for (const key of (schema.required ?? []) as string[])
        if (!Object.hasOwn(record, key)) errors.push(path + "." + key + " is required");
      for (const [key, entry] of Object.entries(record)) {
        const child = Object.hasOwn(properties, key) ? properties[key] : undefined;
        if (child) errors.push(...schemaErrors(child, entry, path + "." + key, depth + 1));
        else if (schema.additionalProperties === false) errors.push(path + "." + key + " is not allowed");
      }
      break;
    }
    case "array": {
      if (!Array.isArray(value)) return [path + " must be an array"];
      if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(path + " has too few items");
      if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(path + " has too many items");
      const items = schema.items as Schema | undefined;
      if (items) value.forEach((item, index) => errors.push(...schemaErrors(items, item, path + "[" + index + "]", depth + 1)));
      break;
    }
    case "string": {
      if (typeof value !== "string") return [path + " must be a string"];
      if (typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(path + " is too short");
      if (typeof schema.maxLength === "number" && value.length > schema.maxLength) errors.push(path + " is too long");
      if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) errors.push(path + " has an invalid format");
      if (schema.format === "uuid" && !UUID.test(value)) errors.push(path + " must be a UUID");
      break;
    }
    case "integer":
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value) || (type === "integer" && !Number.isInteger(value)))
        return [path + " must be " + (type === "integer" ? "an integer" : "a number")];
      if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(path + " is too small");
      if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(path + " is too large");
      break;
    }
    case "boolean":
      if (typeof value !== "boolean") return [path + " must be a boolean"];
      break;
    default:
      return [path + " has an unsupported schema"];
  }
  return errors;
}
