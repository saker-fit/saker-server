import type { ParseResult } from "../../site-pages/csvParsers";
let pending: Promise<unknown> = Promise.resolve();

/** Serialize heavy parsing in disposable workers; never block the UI thread. */
export function parseMigrationFile(file: File, signal: AbortSignal): Promise<ParseResult> {
  const result = pending.then(async () => {
    signal.throwIfAborted();
    const buffer = await file.arrayBuffer();
    signal.throwIfAborted();
    return await new Promise<ParseResult>((resolve, reject) => {
      const worker = new Worker(new URL("../../site-pages/workers/migration.worker.ts", import.meta.url), { type: "module" });
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); worker.terminate(); };
      const abort = () => { cleanup(); reject(new DOMException("Import cancelled", "AbortError")); };
      const timer = setTimeout(() => { cleanup(); reject(new Error("File parsing timed out. Split the export into smaller files.")); }, 15_000);
      signal.addEventListener("abort", abort, { once: true });
      worker.onerror = () => { cleanup(); reject(new Error("The file could not be parsed safely. Try a smaller CSV export.")); };
      worker.onmessage = (event: MessageEvent<{ result?: ParseResult; error?: string }>) => {
        cleanup();
        if (event.data.result) resolve(event.data.result);
        else reject(new Error(event.data.error ?? "The file could not be read."));
      };
      worker.postMessage({ name: file.name, buffer }, [buffer]);
    });
  });
  pending = result.catch(() => undefined);
  return result;
}
