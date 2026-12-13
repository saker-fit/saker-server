export default function FilterBar({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-6">
      <div className="mb-4">
        <h2 className="text-xl font-semibold">{title}</h2>
        {description ? <p className="mt-1 text-sm text-builder-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}
