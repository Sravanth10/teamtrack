# Imported leave and WFO reports

The December 2026 workbook contains 180 leave-sheet records and 286 WFO-sheet records. Match each employee ID to one approved existing TeamTrack account in Stellar. Keep Sanitha's existing lead-admin account and all account roles unchanged. Never create accounts through this import.

Every spreadsheet row is retained in `imported_absence_reports`, including suspected duplicates and incomplete entries. Original headers/cells, workbook SHA-256, sheet and row number remain immutable when a user edits a report. A stable digest/sheet/row key makes reruns idempotent; reruns do not overwrite user corrections. Importing a different workbook version is blocked for manual reconciliation.

## Verification

26 records need verification: date/count disagreements, two missing end dates, duplicate candidates (both records retained), one multi-day 1.5-day entry needing allocation, three calendar-day totals needing confirmation, and four `Yes (Flexi-Holiday)` Ultimatix answers needing classification/answer review. Native reports overlapping the source can add review flags during live preflight.

Same start/end date means one day when the day count is absent. Explicit 0.5-day values stay half days. Missing dates, reasons, categories, approvals and Ultimatix answers are not invented. Explicit qualified Ultimatix answers remain in the original source for review.

Cards marked **Needs verification** have a red border, status and issue list. The dashboard includes a verification-status filter; exports include stated day count, verification status, review notes and source. The edit dialog also exposes original spreadsheet values.

Recorded/verified reports create daily calendar rows. Uncertain and cancelled reports create none. Working-day, calendar-day and custom daily allocation are available; custom dates take 0, 0.5 or 1 and must sum exactly to the stated total before a report can be recorded/verified. Half days do not block a member's task entry as full-day absences do. Calendar history can predate account creation.

Members edit their own imported reports from their existing team-space leave list. Lead admins and supervisors edit from the dashboard Leaves tab, within the existing reporting hierarchy and Build Team scope. Lead admins cannot edit other lead admins or supervisors; supervisors cannot edit other supervisors. The server enforces this scope. These new edit controls apply to imported reports; native reporting controls are unchanged.

Edits use an RPC with a version check to prevent lost concurrent changes. Original source/employee/Build Team cannot be changed. An audit table records before/after snapshots and the authenticated editor. Verification/cancellation requires an explanatory note. Cancel suspected duplicates rather than deleting source records.

## Running and validating

Apply `supabase/migrations/036_imported_absence_reports.sql` after migrations 031–035. Then:

```powershell
npm run test:imports
npm run test:leaves
npm run build
node scripts/import-stellar-absences.mjs
node scripts/import-stellar-absences.mjs --execute
```

The first import command is read-only against Supabase and writes a private plan. Execution inserts all rows in one transaction and verifies totals. Existing Supabase CLI authorization is reused without displaying credentials. Private plan/receipt files live under `.private/stellar-onboarding/` and must stay out of Git.

The employee workbook also stays out of Git. The full-workbook integration test runs when that local file is present and skips when it is absent; the synthetic import and permission tests run in either case.

Email notifications remain paused. Historical imports and edits are explicitly excluded from email queuing even if notifications are enabled later. No frontend deployment is performed by the importer.
