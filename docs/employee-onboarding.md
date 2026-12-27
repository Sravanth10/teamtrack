# Imported employee accounts

The Employees sheet is used only to create the approved Stellar roster. Sanitha
M.A (2170725) is excluded because her existing lead-admin account must be retained.
Leaves and WFO sheets are not imported by this workflow.

Migration 033 requires a native Supabase Auth password update before imported
accounts may read application data or write their profiles. The requirement is
kept in admin-owned app metadata, checked against the database rather than a
browser flag, and cleared by an Auth-table trigger after a real password update.
Existing unmarked accounts retain their existing login behavior.

The `/first-login` screen requires a new password of at least 12 characters, then
offers the existing optional MFA setup and a link to the assigned workspace.
Supabase also enforces its configured password rules and rejects the same password.

Use `node scripts/check-provisioning-access.mjs` for read-only preflight. Apply
`supabase/migrations/033_imported_account_onboarding.sql` before creating accounts.
`node scripts/provision-stellar.mjs --execute` creates only the new roster accounts,
approves their member profiles, and assigns Stellar's active Common space.
Existing email/employee-ID conflicts stop the import; unrelated accounts are never
reset. A saved batch can resume after interruption without resetting passwords.

Credentials are generated with Node's cryptographically secure random generator
and saved only in `.private/stellar-onboarding/`, which is excluded from Git. Do
not copy that directory into a deploy artifact or send the full roster to employees;
give each person their own credentials. The public frontend contains no admin key.
The CLI admin key and its cached management token are used only in memory by the
local scripts. The Windows credential helper must not be run directly because its
stdout is intended only for the capturing management subprocess.

Verify with `node --test tests/onboarding.test.js`, `npm run test:leaves`, and
`npm run build`. `node scripts/verify-imported-login.mjs` checks one new account's
temporary login, profile embedding, data restrictions, and same-password rejection
without changing its credentials. Deploy the frontend before inviting employees
to sign in on the production URL.
