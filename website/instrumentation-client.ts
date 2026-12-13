import { reportClientError } from "@/lib/security/client-error-report";

// Uncaught browser errors and rejected promises, reported to this origin.
// Errors raised by scripts from elsewhere (extensions) are not ours to report.
window.addEventListener("error", (event) => {
  if (event.filename && !event.filename.startsWith(window.location.origin)) return;
  reportClientError("error", event.error);
});
window.addEventListener("unhandledrejection", (event) => {
  reportClientError("unhandledrejection", event.reason);
});
