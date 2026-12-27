# Dashboard leave and WFO reporting

The main supervisor and lead-admin dashboards now have **Report Leave / WFO**.
The member reporting form stays in the team workspace.

| Reporter | May report for |
| --- | --- |
| Supervisor | Themselves; lead admins and members in the selected Build Team |
| Lead admin | Themselves; members in their assigned Build Teams |
| Member | Themselves, through their existing workspace form |

Only approved accounts are eligible. A supervisor cannot report for another
supervisor, and a lead admin cannot report for another lead admin or supervisor.
Search results and database writes enforce these limits independently of the UI.

Role and approval changes also require an approved lead admin/supervisor; only
supervisors may assign or change the supervisor role. Ordinary self-profile
updates continue to work, but cannot be used to obtain reporting privileges.

Lead admins and members choose Discussed With and Approved By contacts for their
Build Team. Supervisors do not see or supply either field when reporting their
own absence or someone else's. The server derives this exemption from the
authenticated reporter's role. Existing reports retain their recorded contacts.
A team space is not selected or displayed. Leave subtypes, required reasons,
leave IDs, Ultimatix answers and working-day rules are kept.

Both WFO subtypes also require an **Applied in Ultimatix?** Yes/No selection in
the dashboard and member forms. The answer appears in leave details and the
Excel leave report. Existing reports remain unchanged and have no assumed answer.

Dashboard submissions remain daily `tasks` rows with title `Leave`, so existing
calendars and leave-day checks continue to use the person taking the absence.
Their `team_id` is null, and `leave_lab_id` supplies Build Team scope. Ordinary
tasks still require a team space. Member-created leave rows retain their
existing workspace association.

`created_by` identifies the person taking leave. The server stamps `reported_by`
from the signed-in user and keeps their name and employee ID as a snapshot.
Client-supplied reporter fields are overwritten, and audit fields cannot be
edited. Reports made on another person's behalf display **Reported by** in
leave cards, the affected member's leave history, and the Excel leave report.
Existing rows are neither rewritten nor given invented reporting identities.

## Applying the change

1. Review and run the entire `supabase/migrations/031_dashboard_absence_reporting.sql`
   file in the Supabase SQL Editor. It is transactional and can be re-run.
2. Run `supabase/migrations/032_wfo_ultimatix_status.sql` to enable the additional
   WFO answer in the dashboard RPC. Run migrations in order.
   Run `supabase/migrations/035_supervisor_absence_contacts.sql` before testing
   supervisor submissions without the approval-contact fields.
3. Use the local application to check supervisor self-reporting, lead-admin
   self-reporting, and reporting on behalf of a member.
4. Deploy the frontend when ready. No deployment or live database changes are
   performed by the local implementation.

The additive migration can run before the frontend deployment. It preserves the
existing member form's insert shape. Before it runs, existing leave views remain
available, but the dashboard form explains that reporting is not available yet.

`npm run test:leaves` runs the actual migration in an isolated in-memory
PostgreSQL database (PGlite), including the role matrix, old permissive task
policies, direct-write enforcement, reporter attribution, RLS visibility, date
and approval validation, and compatibility with historical rows. It does not
connect to Supabase. Login and MFA are unchanged.
