# Storage Busboy security backport

As of October 11, 2026, base commit ecc5b51ddfe20da2c56029fde96a4fb29524c808.
This derived image retains the pinned Storage 1.74.0 base. It changes only
three header dictionaries to Object.create(null) and the multipart skip table
to Uint16Array, addressing GHSA-x8mw-p69m-v3mx and GHSA-xjh9-v7x6-24jw.
These are the relevant fixes in the integrity-verified official Busboy 3.2.1
artifact. The unrelated header-parser rewrite is deliberately not imported.

The manifest retains upstream artifact integrity, original file hashes,
upstream fixed file hashes, and exact backport hashes. The build validates all
before/after bytes and the installed 3.1.1 version before either file changes.
It runs without network access; no runtime or package installation occurs.
The original MIT notice is retained. Busboy's package version stays 3.1.1:
version-only scanners still match both advisories. This is a documented backport,
not a claim that the image has been upgraded to upstream Busboy 3.2.1.

Use busboy-http-probe.mjs with --disposable-pristine and --disposable-fixed
for actual HTTP reproduction and corrected-parser coverage. The real Storage
gateway regression is included in the edge, storage and backup profiles.
No full-package security, redistribution or production acceptance follows.
