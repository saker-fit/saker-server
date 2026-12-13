import type { ConsoleMessage, Page } from "@playwright/test";

const hydrationWarningPatterns = [
  /Hydration failed/i,
  /Minified React error #418/i,
  /Text content did not match/i,
  /server rendered (?:HTML|text) didn't match/i,
  /did not match the client/i,
  /A tree hydrated but some attributes/i,
];

type ConsoleFailure = {
  kind: "console" | "pageerror";
  text: string;
};

function isHydrationWarning(text: string) {
  return hydrationWarningPatterns.some((pattern) => pattern.test(text));
}

function formatConsoleMessage(message: ConsoleMessage) {
  const location = message.location();
  const suffix = location.url ? ` (${location.url}:${location.lineNumber})` : "";
  return `${message.type()}: ${message.text()}${suffix}`;
}

export function attachHydrationConsoleFailures(page: Page) {
  const failures: ConsoleFailure[] = [];

  page.on("console", (message) => {
    const text = formatConsoleMessage(message);
    if (isHydrationWarning(text) || message.type() === "error" || /violates.*content security policy|refused to.*content security policy/i.test(text)) {
      failures.push({ kind: "console", text });
    }
  });

  page.on("pageerror", (error) => {
    const text = error.stack || error.message;
    failures.push({ kind: "pageerror", text });
  });

  return {
    assertNoFailures() {
      if (failures.length > 0) {
        throw new Error(
          `Hydration console failures:\n${failures
            .map((failure) => `${failure.kind}: ${failure.text}`)
            .join("\n\n")}`,
        );
      }
    },
  };
}
