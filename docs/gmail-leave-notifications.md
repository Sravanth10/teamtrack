# Gmail leave and WFO notifications

New leave and WFO reports can send an email from a dedicated personal Gmail
account to a fixed recipient. The recipient comes only from server settings;
Discussed With and Approved By remain report details and never choose the email
destination. There is no new Alerts tab or notification-permission feature.

Each successful submission receives one report UUID. A database statement trigger
captures all its daily task rows in one private delivery-queue entry. The existing
dashboard RPC already provides this UUID; the member form now provides one too.
The email includes the employee, employee ID, Build Team, absence category,
dates, working-day count, reason, reported approval contacts, Ultimatix answer
where applicable, and the person who submitted it. It is a notification, not a
new approval workflow. No team-space name is included.

Historical SQL/service-role Excel imports, pre-existing records, holidays, and
rows without a report UUID do not enqueue mail. Cancelled/changed reports are
checked before sending. Existing login, MFA and reporting permissions remain.

## Create the sender account

1. Create the dedicated Gmail account yourself.
2. Enable Google 2-Step Verification on that account.
3. Open <https://myaccount.google.com/apppasswords> and create an App Password
   named **TeamTrack**. Google may not offer App Passwords on some accounts.
4. Enter the Gmail address and App Password into `.private/gmail.env` locally.
   Do not send the App Password in chat. The private directory is excluded from
   Git. Use `GMAIL_SENDER` and `GMAIL_APP_PASSWORD`, never `VITE_` variables.

The local file already has the requested fixed test recipient. Keep
`ABSENCE_EMAIL_ENABLED=false` until the database migration and test are ready.

## Database setup

Review and apply `supabase/migrations/034_absence_email_queue.sql` after migration
031. It is transactional and safe to rerun. It creates two private tables and
service-role-only delivery functions. The initial setting is **disabled**;
rerunning the migration preserves the current enabled setting.

Enable queueing only when ready to test new reports:

```sql
UPDATE public.absence_email_settings SET enabled = true WHERE singleton;
```

This starts queueing future interactive submissions only. It does not backfill
old reports or send email by itself.

## Local test

1. Fill in `.private/gmail.env`; set its `ABSENCE_EMAIL_ENABLED=true`.
2. Start TeamTrack locally and submit one new leave or WFO for testing. All
   daily rows are still saved normally; email delivery happens separately.
3. Preview the queue without sending:

   `node --env-file=.private/gmail.env scripts/run-absence-email-worker.mjs`

4. Send queued notifications to the fixed recipient explicitly:

   `node --env-file=.private/gmail.env scripts/run-absence-email-worker.mjs --send`

The local runner reuses the signed-in Supabase CLI admin client in memory, so
the local `SUPABASE_SERVICE_ROLE_KEY` field may remain blank. The dedicated Gmail
credentials must be present. The default local command does not claim or send
jobs. A live test has not been completed until an email reaches the test inbox.

## Production configuration and deployment

Set these variables in Netlify with **Functions scope**, then deploy when ready:

| Variable | Value |
| --- | --- |
| `ABSENCE_EMAIL_ENABLED` | `true` when ready to send |
| `GMAIL_SENDER` | Dedicated personal Gmail address |
| `GMAIL_APP_PASSWORD` | Its Google App Password |
| `GMAIL_NOTIFICATION_TO` | One fixed recipient address |
| `SUPABASE_URL` | Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only service-role key |

Never place a service-role key or Gmail password in frontend environment
variables, `netlify.toml`, source code, or a Git commit. `.env.gmail.example`
contains empty example values only. The production function needs Node 20 or
newer for the pinned Nodemailer package.

Email delivery and its scheduled deployment are currently disabled. The entry
point is stored in `netlify/disabled-functions/absence-emails.mjs`, outside the
configured functions directory, so production deploys do not create an unused
per-minute job or a public send-email endpoint.

Only after delivery is explicitly enabled and tested, move that entry point to
`netlify/functions/absence-emails.mjs` and deploy. It then runs once per minute
on production and processes up to three queued reports per run. Preview deploys
do not automatically run its schedule. Function execution uses Netlify compute
credits; this is not an unlimited free email service.

## Delivery and troubleshooting

- SMTP connects to `smtp.gmail.com:465` with TLS. Gmail credentials stay on the
  server. This does not modify Supabase Auth email/SMTP settings.
- A fixed recipient is frozen on the first claim. Changing the configured
  recipient affects new jobs, not the destination of already attempted retries.
- Definite transient failures retry with a delay, up to five attempts. Definite
  permanent failures are marked failed. The report itself remains saved.
- SMTP cannot guarantee exactly-once delivery. A timeout after message submission
  or an interrupted worker may mean Gmail accepted it. Such jobs are marked
  `uncertain` and held for manual inspection of Gmail's Sent folder before any
  resend; they are never automatically retried.
- Up to 100 sent/in-flight/uncertain messages are allowed in a rolling 24 hours.
  Further jobs remain queued. The dedicated Gmail account is still subject to
  Google's sending limits and security checks.
- Delivery to a TCS inbox must be tested: acceptance by Gmail does not prove
  inbox placement. Check Gmail's Sent folder, bounces, and the recipient's spam
  folder when troubleshooting.

Private queue status, without reading report bodies:

```sql
SELECT id, report_id, status, attempts, error_code, created_at, sent_at
FROM public.absence_email_outbox
ORDER BY created_at DESC;
```

Pause both future queueing and sending when needed: set the database `enabled`
flag to false and set Netlify's `ABSENCE_EMAIL_ENABLED=false`. Existing queued
jobs remain stored for review. Do not requeue an uncertain delivery without
checking whether it was already accepted.

## Validation

`npm run test:email` tests the actual queue migration in isolated PostgreSQL
(PGlite), recipient configuration, SMTP result handling, worker claims and email
content using a mocked transport. `npm run test:leaves` verifies existing report
permissions and the reporting integration. These tests do not send real email.

References: [Google App Passwords](https://support.google.com/accounts/answer/185833),
[Netlify scheduled functions](https://docs.netlify.com/build/functions/scheduled-functions/),
[Gmail sending limits](https://support.google.com/mail/answer/22839).
