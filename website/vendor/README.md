# Vendored dependencies

`api-client/` is the byte-for-byte official Saker client at the commit and file
hashes in its provenance manifest. `npm run build:api-client` rejects changed,
missing or extra source files before compilation. Update it by exporting a
reviewed upstream commit; do not patch the snapshot independently.

`xlsx-0.20.3.tgz` was retrieved from SheetJS's official distribution:
https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz

SHA-256: `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8`

The tarball includes the upstream license. It is installed through the local
package-lock integrity entry, following SheetJS's vendoring guidance:
https://docs.sheetjs.com/docs/getting-started/installation/nodejs/

The import worker applies compressed/actual decompressed size, entry, row, cell,
file and batch limits and a termination deadline before returning parsed data.
Parser upgrades and resource controls are both required; an audit result alone
does not establish safe processing of arbitrary uploads.
