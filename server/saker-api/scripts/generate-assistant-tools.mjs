/* global URL, console, process */
// Generates client/src/assistant-tools.ts from the shared AI tool contract.
// Usage: node scripts/generate-assistant-tools.mjs [--check]
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';

const root = fileURLToPath(new URL('..', import.meta.url));
const specPath = new URL(
  '../../../contracts/saker-api/v1/ai-assistant-tools.json',
  import.meta.url,
);
const outputPath = new URL('../client/src/assistant-tools.ts', import.meta.url);

const spec = JSON.parse(await readFile(specPath, 'utf8'));
const source = `// Generated from contracts/saker-api/v1/ai-assistant-tools.json by
// scripts/generate-assistant-tools.mjs. Do not edit; edit the contract and regenerate.

export const assistantToolSpec = ${JSON.stringify(spec)} as const;

export type AssistantToolSpec = typeof assistantToolSpec;
export type AssistantTool = AssistantToolSpec['tools'][number];
export type AssistantToolName = AssistantTool['name'];
export type AssistantToolKind = AssistantTool['kind'];
export type AssistantChangeDomain = keyof AssistantToolSpec['changeDomains'];
/**
 * Tools on the "app" surface read through the Saker app itself, so only its chat offers them:
 * the website chat and MCP have no way to run them.
 */
export type AssistantSurface = 'mcp' | 'chat' | 'app';

/** Tools offered on a surface. Chat models never receive apply tools. */
export function assistantToolsFor(
  surface: AssistantSurface,
): readonly AssistantTool[] {
  return assistantToolSpec.tools.filter(
    (tool) =>
      (tool.surfaces as readonly string[]).includes(surface) &&
      (surface === 'mcp' || tool.kind !== 'apply'),
  );
}

/** The describe_change_commands result, answered from the contract itself. */
export function assistantChangeCommands(domain: AssistantChangeDomain): {
  domain: AssistantChangeDomain;
  commands: AssistantToolSpec['changeDomains'][AssistantChangeDomain]['commands'];
} {
  return { domain, commands: assistantToolSpec.changeDomains[domain].commands };
}

/** A tool's input JSON Schema with local definitions inlined. */
export function assistantToolInputSchema(
  tool: AssistantTool,
): Record<string, unknown> {
  return inlineDefinitions(tool.input) as Record<string, unknown>;
}

function inlineDefinitions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inlineDefinitions);
  if (value === null || typeof value !== 'object') return value;
  const ref = (value as { $ref?: unknown }).$ref;
  if (typeof ref === 'string') {
    const name = ref.replace('#/definitions/', '');
    const definition = (
      assistantToolSpec.definitions as Record<string, unknown>
    )[name];
    if (definition === undefined)
      throw new Error('Unknown assistant tool definition ' + ref);
    return inlineDefinitions(definition);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      inlineDefinitions(entry),
    ]),
  );
}
`;
const config = await prettier.resolveConfig(fileURLToPath(outputPath));
const formatted = await prettier.format(source, {
  ...config,
  filepath: fileURLToPath(outputPath),
});

if (process.argv.includes('--check')) {
  const current = await readFile(outputPath, 'utf8').catch(() => '');
  if (current.replace(/\r\n/g, '\n') !== formatted) {
    console.error(
      'client/src/assistant-tools.ts is stale; run node scripts/generate-assistant-tools.mjs',
    );
    process.exit(1);
  }
  console.log('assistant-tools.ts is up to date');
} else {
  await writeFile(outputPath, formatted);
  console.log('Wrote client/src/assistant-tools.ts in ' + root);
}
