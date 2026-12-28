/**
 * Structured data for search engines. It is data, not a script the browser
 * runs, so the CSP does not apply; "<" is escaped so no value can close the tag.
 */
export default function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }}
    />
  );
}
