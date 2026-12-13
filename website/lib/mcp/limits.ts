export const LIMITS = Object.freeze({
  // A whole create_program change (up to 256 KiB at Saker) plus the JSON-RPC envelope.
  requestBytes: 272 * 1024,
  argumentBytes: 4 * 1024,
  writeArgumentBytes: 264 * 1024,
  resultBytes: 48 * 1024,
  apiResponseBytes: 256 * 1024,
  pageSize: 25,
  maximumPageSize: 50,
  requestMilliseconds: 15_000,
  // Saker's own database budget is 7 s (8 s with connect); a cold backend's
  // first changeset needs more than the old 5 s here.
  apiMilliseconds: 10_000,
});
