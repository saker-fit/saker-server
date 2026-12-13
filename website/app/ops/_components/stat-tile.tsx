import Link from "next/link";

export default function StatTile({
  label,
  value,
  href,
}: {
  label: string;
  value: number;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="rounded-3xl border border-builder-border bg-builder-surface/70 p-6 transition-colors hover:bg-builder-surface-hover"
    >
      <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">{label}</p>
      <p className="mt-4 text-4xl font-semibold text-builder-text">{value}</p>
    </Link>
  );
}
