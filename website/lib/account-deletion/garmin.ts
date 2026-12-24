/**
 * Ends Saker's access at Garmin when an account is deleted. The Saker API holds
 * the Garmin keys, so this asks it to forget the caller's link, which also
 * removes the registration at Garmin. Best effort: the stored Garmin tokens go
 * with the account's data either way. The app's delete-account Edge Function
 * does the same.
 */
export async function forgetGarminLink(
  accessToken: string,
  options: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {},
): Promise<"done" | "failed" | "not_configured"> {
  let url: URL;
  try {
    // Not SAKER_API_ORIGIN: that is the name the API announces, on Saker Cloud the website itself.
    const base = (options.env ?? process.env).SAKER_API_BASE_URI?.trim().replace(/\/+$/, "");
    url = new URL(`${base}/garmin/link`);
  } catch {
    return "not_configured";
  }
  if (url.protocol !== "https:") return "not_configured";
  try {
    const response = await (options.fetchImpl ?? fetch)(url, {
      method: "DELETE",
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    return response.ok ? "done" : "failed";
  } catch {
    return "failed";
  }
}
