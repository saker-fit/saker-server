import { getRuntime } from "../connect-ai/runtime.ts";
export const mcpDeployment = getRuntime()?.deployment ?? null;
