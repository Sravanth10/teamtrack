# Resend with a free subdomain

This is a candidate setup, not a registered or verified domain. No DNS records
have been created and no email has been sent through Resend yet. The existing
Supabase email queue is installed but disabled.

FreeDNS advertises free shared subdomains and supports TXT and MX records.
Those record types are required for the Resend DNS verification process. A
particular free hostname still needs to be accepted and verified by Resend;
DNS support alone does not establish that it will work or reach a TCS inbox.

## One-time account and hostname setup

1. Create your free account at <https://freedns.afraid.org/signup/> and verify
   its email address yourself. Keep the account password out of chat.
2. Pick an available hostname through the FreeDNS shared domain registry.
   `rb-aist-leave` is a suggested label, not a reserved name. Prefer a shared
   parent domain operated by FreeDNS itself, as its FAQ recommends for email
   use. The actual hostname depends on the chosen parent and availability.
3. Create a free Resend account at <https://resend.com/signup>.
4. Save the actual hostname in `.private/resend.env` as `RESEND_DOMAIN`. Set
   `RESEND_FROM_EMAIL=notifications@YOUR_REGISTERED_HOSTNAME`.
5. Create a full-access setup API key in Resend and save it as
   `RESEND_SETUP_API_KEY` in the private file. This key is needed for domain
   management. After verification, create a sending-only key scoped to this
   domain and save that as `RESEND_API_KEY` for runtime use. Do not put keys in
   chat, frontend variables, or source control.

## Add and verify the hostname

The helper defaults to reading status. Explicit `--create` adds the hostname to
your Resend account; it does not register the hostname with FreeDNS:

```text
node --env-file=.private/resend.env scripts/resend-domain.mjs --create
```

This writes `.private/Resend-DNS-records.md` with the exact record names and
values returned by Resend for your account. Add those records in FreeDNS and
then start verification:

```text
node --env-file=.private/resend.env scripts/resend-domain.mjs --verify
```

Verification is asynchronous. Check again without flags until the status is
`verified`. If FreeDNS does not permit the required nested TXT/MX names, or
Resend declines the shared hostname, stop before enabling notifications.

## TeamTrack settings

`.private/resend.env` selects the HTTPS transport and already has the requested
test recipient and the dedicated Gmail account as Reply-To. The From address
will be the address on the verified free hostname. This does not send as Gmail,
and the Gmail App Password is not used by the Resend transport.

The same durable queue, fixed-recipient restriction, cancellation checks,
bounded retries, and review of uncertain sends apply. Requests include a stable
Resend idempotency key; Resend retains these keys for 24 hours. Network failures
and uncertain server results are held rather than automatically sent again.
Free Resend quota is shared with other use on that Resend account. The existing
queue cap is 100 notifications per rolling 24 hours, which is not a replacement
for the provider's daily and monthly limits.

Keep `ABSENCE_EMAIL_ENABLED=false` and the database queue disabled until the
sender is verified and a test to the fixed recipient is ready. After activation,
the existing local worker supports this settings file:

```text
node --env-file=.private/resend.env scripts/run-absence-email-worker.mjs
node --env-file=.private/resend.env scripts/run-absence-email-worker.mjs --send
```

The first command is a dry run. The second sends real queued notifications and
must be used only after verifying the sender and recipient. Production still
needs reviewed deployment and server-only Netlify variables; no production
deployment has been performed by this setup.

Sources: [FreeDNS features](https://freedns.afraid.org/signup/features/),
[FreeDNS FAQ](https://freedns.afraid.org/faq/),
[Resend domain creation](https://resend.com/docs/api-reference/domains/create-domain),
[Resend idempotency keys](https://resend.com/changelog/idempotency-keys).
