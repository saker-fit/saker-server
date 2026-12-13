# Account deletion and receipt reconciliation

The website requires a validated primary owner, a fresh password for that same
owner, the permanent-deletion acknowledgement and typed `DELETE`. Its service-only
deletion request must permit progress before any AI cleanup starts. Every manifest
page must match that owner and request; Redis retirement independently checks the
owner on each exact connection. No public endpoint accepts a cleanup manifest.

Before removing authentication, the website confirms AI cleanup, owner-prefixed
storage removal and a successful authoritative database deletion transaction.
Storage is listed again after removal. An unrelated gateway 404, malformed listing,
remaining object or malformed database acknowledgement prevents the final
checkpoint and authentication deletion. Only a confirmed missing optional bucket
can be skipped. The database transaction's remaining Auth cascades execute with
Auth deletion.

The website then stores an acknowledged checkpoint on the existing request row,
filtered by exact request ID, owner and `in_progress` status:
`data_deletion_verified: true`, `receipt_phase: data_deleted_auth_pending`.
Authentication is removed only after that checkpoint is confirmed. A successful
Auth lookup with `user: null` or the explicit provider `user_not_found` response
establishes absence; an unavailable or malformed lookup does not.

After verified Auth absence, completion is a receipt operation. It updates only
the existing request row and never uses the legacy user-only completion UPSERT.
There are at most three attempts, with a three-second bound on each receipt read
and write. Each attempt first reads the exact checkpoint, allowing recovery when
the preceding completion write succeeded but its acknowledgement was lost.

If completion cannot be acknowledged, the result is `deleted_receipt_pending`
with `deleted`, `deletion_verified` and `receipt_pending` all true. The UI confirms
the verified deletion and supplies an opaque request reference. It directs the
deleted owner to save the reference and contact support, without asking them to
authenticate or repeat deletion. Logs contain only the request reference, fixed
stage and outcome; they exclude passwords, identity fields, content and provider
exception details.

If authentication absence is unverified after the data checkpoint, the result is
`verification_pending` with `deletion_verified: false`. The existing checkpoint
and in-progress barrier remain in place. The website does not relabel the request
as failed, tell the owner deletion succeeded, or suggest starting another request.

## Operator procedure

1. Locate the exact durable request using the opaque reference. Verify its
   recorded owner under existing support controls; the reference grants no
   authority. Do not create a replacement request.
2. Inspect the exact owner/request checkpoint. If it is absent, failed, malformed
   or lacks `data_deletion_verified: true`, stop receipt-only reconciliation and
   investigate the failed data step. Do not declare the account deleted.
3. Use the server-only `reconcileDeletedAccountReceipt` helper with that exact
   owner and request. It rechecks the checkpoint and independently verifies Auth
   absence before updating the receipt. It performs no data deletion, Auth
   deletion, identity rebinding or broad Redis cleanup.
4. A `completed` result acknowledges the receipt. A verified
   `deleted_receipt_pending` result requires another bounded operator attempt
   after the database/transport recovers. An Auth verification error requires
   investigation; it is not evidence of completed deletion.

There is no unauthenticated reconciliation endpoint, scheduled production cleanup
or claim that hosted restore/backup operations have been tested here. Minimal
security tombstones and durable deletion/audit receipts remain. Independent
assistant/Auth0 accounts, browser-local drafts, Apple Health and Health Connect
copies are outside this deletion's scope. This runbook accompanies local source
and mocked/disposable tests; deployment and production acceptance are separate.

Focused regressions cover healthy deletion, missing optional buckets, false
storage acknowledgements, malformed database/Auth responses, checkpoint failure,
completion lost acknowledgement, permanent completion outage, receipt-only
recovery, exact owner/request manifest checks and truthful browser outcomes.
