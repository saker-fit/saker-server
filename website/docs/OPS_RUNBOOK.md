# `/ops` runbook

What the admin area is for, what each page and action does and does not do,
how to read the audit log, and what to do when the health page says something
needs attention.

`/ops` is open only to accounts with the admin role (`is_admin`), and only while
that account's session is live. Everything an admin does there is written to the
audit log, including looking at an account.

## Ground rules

- **State, not content, for accounts.** The account pages (`/ops/accounts`)
  show whether something exists, its status and how much there is. They never
  show what a person logged, wrote or uploaded. If an account-support task seems
  to need someone's content, it is not an `/ops` task.
- **The one exception: reported content.** A report's page
  (`/ops/reports/<id>`) shows what was reported (the post or comment text, a
  snapshot of it, its images) and the reporter's note, because a moderation
  decision cannot be made without them. Look only at the reported item, only to
  decide the report.
- **Nothing is shown unless the lookup was recorded.** Searching for accounts and
  opening an account are written to the audit log first. If that write fails,
  the page shows nothing and says so. Try again; do not work around it.
- **Every change is recorded twice.** Before a change runs, an entry with
  status `pending` is written, naming the target and the reason. After it runs,
  the same entry becomes `succeeded` or `failed`. If the first write fails,
  nothing is changed.
- **A failed or uncertain change is not proof that nothing happened.** The error
  message gives an audit reference. Check the target's current state and that
  audit entry before trying again.
- **A failed read is not "nothing there".** When a section says it could not be
  loaded, the answer is unknown, not zero.

## Pages

| Page | What it is for |
| --- | --- |
| `/ops` | Start page: counts of official events, event instances (and Arena races when Arena is on), and links to everything below. |
| `/ops/accounts` | Find an account by email, display name, username or account ID. The search text itself is not stored; the fact that a search was made is. Email search covers every account once the backend's email search is on the database (at least 3 characters, first 20 matches); until then, and for shorter text, it reads the newest 1,000 accounts. |
| `/ops/accounts/<id>` | One account's state: sign-in and email confirmation, profile settings, roles, social suspension, deletion requests, how many activities of each kind exist and when the latest was logged, connected AI assistants (name, when connected, whether used in the last hour; nothing older is recorded), and the last admin entries about it. Support actions are at the bottom. |
| `/ops/health` | One check each of the database, the sign-in service, the Saker API and the connection store (Redis), plus account deletions and admin changes that need attention. See [Health page](#health-page). |
| `/ops/audit` | The audit log. Filter by admin, action, table, date, operation ID and outcome. See [Reading the audit log](#reading-the-audit-log). |
| `/ops/reports` | Queue of social reports (posts, comments, accounts). Mark under review, resolve with no action, dismiss, hide or restore a post or comment, suspend or lift a social suspension. Each needs a reviewer note. See also [Content-report email](#content-report-email). |
| `/ops/events` | Catalog of official events (races and similar). Create, edit, and generate the event's badge image. |
| `/ops/instances` | Specific occurrences of an event that can be shared by link. The database limits one account to 3 new instances an hour and 10 a day. |
| `/ops/share-tokens` | Look up, create or revoke the opaque tokens behind event share links. Revoking one breaks every link that uses it. |
| `/ops/flagged-foods` | Food barcodes people flagged as wrong, grouped by barcode, with a review status (open, resolved, ignored). |
| `/ops/arena/events` | Arena official races. Arena is hidden from people today; this matters only if it is switched back on. |
| `/ops/design` | Internal design workspace. Not an operational page. |

## Support actions on an account

Each action needs a reason of 10 to 500 characters, which is stored with it in
the audit log. One admin can run at most 10 support actions a minute. The server
reads the account's state again before doing anything, so what the page showed
does not decide whether an action runs.

While a deletion is under way (in progress or failed), no other action is
offered: the person has asked to leave. If deletion requests could not be read,
the actions are refused too, because it is then unknown whether a deletion is
under way.

| Action | What it does | What it does not do |
| --- | --- | --- |
| **Send a password-reset email** | Sends the normal reset email to the address already on the account. | Does not set or reveal a password, and cannot send to an address the admin types. Does not sign the person out. |
| **Sign out everywhere** | Ends every sign-in on every device for the account at once, for example after a lost phone or a shared computer: the next request from any device is refused, and the person has to sign in again. Not offered on your own account. | Does not change the password or any data. Does not disconnect AI assistants (the person disconnects those in Settings → AI & connections). The phone app keeps showing what it has already saved on the phone until the person signs in again. |
| **Resend the confirmation email** | Sends the sign-up confirmation email again, to the address on the account. Offered only when the email is not confirmed yet. | Does not mark the email as confirmed. |
| **Suspend social features** | Suspends the account's social features, with a category (spam, harassment, impersonation, unsafe content, other) and the reason as the note. | Does not block sign-in or touch the person's training data. Does not delete or hide existing posts; use the report queue for those. |
| **Restore social features** | Lifts the suspension, then reads it back to confirm it was lifted. | Does not restore posts or comments hidden through the report queue. |
| **Finish a failed deletion** | Re-runs a deletion the person started that failed, or that has gone an hour without progress. Needs `DELETE` typed to confirm. If the sign-in is already gone, it only verifies and records the stored checkpoint. Reports success only when the backend confirms the data and the sign-in are gone. | Never starts a deletion: only the person can ask for one. Not available on your own account. Cannot be undone. |

Not possible from `/ops`, on purpose: changing an email address, setting a
password, signing in as the person, or starting a deletion.

**Not yet tested against the real services.** None of these actions had been
run in production when this page was written. The two email actions use the
service-role credentials and assume the sign-in service sends without a captcha
for them. Try "Send a password-reset email" on a test account first; if it
fails, it fails cleanly with an audit reference.

## Reading the audit log

Each row is one entry in `admin_audit_logs`: who (admin account ID), what
(action), which table and which record, when, and a payload.

Two kinds of entry:

- **Reads** (`payload.kind` is `read`): `search_accounts` (a search was made;
  the search text is not stored) and `view_account` (an account page was
  opened; the target is that account's ID). These say who looked at which
  account. They are personal data about both people. The owner set their
  retention at one year (2026-11-15); the backend will delete older read rows
  once that rule is added. Until then they are kept with the rest of the log.
- **Changes**: every other action. The payload has `operation_id`, `status`
  (`pending`, `succeeded` or `failed`), `started_at`, `finished_at`, what was
  intended (`intended`: target, reason, category) and what was done
  (`mutation`). Support actions appear as `support_<action>` on `auth.users`.

What a change's status means:

| Status | Meaning | What to do |
| --- | --- | --- |
| `succeeded` | The change ran and its outcome was recorded. | Nothing. |
| `failed` with `needs_reconciliation` | The change raised an error. It may still have partly happened. | Check the target's current state. If the change is not there, it is safe to try again. |
| `pending` for more than a few minutes | The change started but its outcome was never recorded (a timeout, a crash, a lost answer). | Same as above: look at the target, then decide. Do not assume it failed. |

The audit page marks entries that need this check. Search by the reference an
error message gave you with the operation-ID filter.

## Content-report email

**Not live yet.** The database side is in place, but the email function is not
deployed and its settings are not set. Until it is live, check `/ops/reports`
for new reports yourself.

When live: every new report in `content_reports` queues one plain-text email,
sent after the report is saved. A report is never delayed or refused because of
the email.

- **Subject:** "Saker report: `<reason>` on `<target type>`".
- **Body:** report ID, target type (post, comment or user profile), target ID,
  reason code, reporter's account ID, and when it was made. It never contains
  the reported content, the reporter's note or a copy of the target; those stay
  in the database and are reviewed at `/ops/reports/<id>`.
- **Recipient and sender:** chosen by the owner when the function is set up.

What to do on receipt (which actions to take and the 24-hour response target)
will be in the backend's moderation runbook: _link to follow when it is
written_. The actions themselves are on `/ops/reports/<id>`.

The function and its trigger are owned by the backend repository
(`sakerpro-android`: migration `20261113100500_content_report_email.sql` and
`supabase/functions/notify-content-report`).

## Health page

The page checks each service once, when it loads. It is not a monitor and
alerts nobody. A line is green only when it was actually measured.

| Line | When it needs attention | What to do |
| --- | --- | --- |
| Database | It did not answer, or answered with an error. | Check the Supabase dashboard for the project's status (paused, over a limit, an incident). Most of the site and the app depend on it. |
| Sign-in service | It did not answer, or answered with an error. | Check Supabase Auth status. People cannot sign in or reset passwords while it is down. |
| Saker API (assistant and AI connections) | No answer in time, or an error. | On its current free plan the API sleeps when idle and takes about a minute to wake. Reload after a minute. If it still fails, check the Render dashboard and its logs. |
| Connection store (Redis) | It did not answer, or answered with an error. | Check Upstash. AI connections and rate limits depend on it; while it is down, AI assistants cannot connect and some limits refuse requests. |
| Account deletions | One or more deletions failed, or have run over an hour without progress. | A person asked for their data to be deleted. The page gives a count, not the account: find the account ID in the Supabase dashboard (`account_deletion_requests`, status `failed` or `in_progress`), open `/ops/accounts/<id>` and use "Finish a failed deletion". If it fails again, keep the audit reference and look at the hosting logs for that time. |
| Admin changes | An admin change in the last 30 days has an uncertain outcome. | Open the Audit page, find the marked entries, check each target's state, then retry only what did not happen. |
| Scheduled database jobs | An active job failed in the last day. "No recent run" is not a failure: the run history keeps 7 days. | In the Supabase dashboard, open Integrations → Cron and read that job's latest runs. A failing score job means scores and XP stop updating; tell the backend session. |
| Score recompute queue | The oldest item has waited over 30 minutes (for `progression_enqueue_misses`, which is retried nightly: over 26 hours). | The job that drains it has stopped. Check the scheduled jobs line and the database logs. Nothing is lost; items wait until it runs again. |
| Backups | The newest successful backup is over 13 hours old. | Open the backup workflow in GitHub Actions (backend repository). A common cause is running out of Actions minutes. |
| Grey "not checked" | A setting is missing in this environment. | Expected in local or preview environments; in production, check the environment variables. |

Jobs, the queue and backups come from the backend's read-only report
(`admin_system_health()`). Until that report exists on the database they are
listed under "Not measured yet", and backups stay there until the backup job
reports its first success. Errors in pages and the app are never shown as
healthy: they need an error tracker, which does not exist yet.
