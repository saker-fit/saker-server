import Link from "next/link";

export default function AdminForbiddenPage() {
  return (
    <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-10">
      <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">403</p>
      <h1 className="mt-3 font-headline text-3xl font-bold tracking-tight text-builder-text">Admin access required</h1>
      <p className="mt-4 max-w-2xl text-sm leading-7 text-builder-muted">
        Your account is authenticated, but it does not have an admin role in the isolated
        <code className="mx-1 rounded bg-builder-bg px-1.5 py-0.5 text-builder-text">user_roles</code>
        table.
      </p>
      <div className="mt-8 flex gap-3">
        <Link
          href="/"
          className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
        >
          Back to site
        </Link>
        <Link
          href="/login?next=/ops"
          className="rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white"
        >
          Switch account
        </Link>
      </div>
    </section>
  );
}
