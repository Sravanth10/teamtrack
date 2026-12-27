-- New interactive reports only. Historical SQL/Excel imports never enqueue mail.
-- Sending and queueing remain disabled until explicitly configured.
BEGIN;

CREATE TABLE IF NOT EXISTS public.absence_email_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO public.absence_email_settings (singleton, enabled) VALUES (true, false)
  ON CONFLICT (singleton) DO NOTHING;
ALTER TABLE public.absence_email_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.absence_email_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.absence_email_settings TO service_role;

CREATE TABLE IF NOT EXISTS public.absence_email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL UNIQUE,
  subject_id uuid NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sending', 'retry', 'sent', 'failed', 'uncertain', 'cancelled')),
  recipient_email text,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_token uuid,
  lease_expires_at timestamptz,
  last_attempt_at timestamptz,
  error_code text,
  message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
ALTER TABLE public.absence_email_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.absence_email_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.absence_email_outbox TO service_role;
CREATE INDEX IF NOT EXISTS absence_email_outbox_pending_idx
  ON public.absence_email_outbox (next_attempt_at, created_at) WHERE status IN ('queued', 'retry');

CREATE OR REPLACE FUNCTION public.enqueue_absence_email()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.absence_email_settings WHERE singleton AND enabled
  ) THEN RETURN NULL; END IF;

  -- AFTER STATEMENT sees every working-day row from the one bulk submission.
  -- A stable report UUID, not a description/date heuristic, deduplicates mail.
  INSERT INTO public.absence_email_outbox (report_id, subject_id, payload)
  SELECT n.leave_report_id, n.created_by, jsonb_build_object(
    'subject_name', u.name, 'subject_email', u.email, 'employee_id', u.employee_id,
    'lab_name', l.name, 'description', n.description,
    'reported_by_name', n.reported_by_name, 'reported_by_employee_id', n.reported_by_employee_id,
    'from_date', min((n.created_at AT TIME ZONE 'UTC')::date),
    'to_date', max((n.created_at AT TIME ZONE 'UTC')::date),
    'days', count(*), 'task_ids', jsonb_agg(n.id ORDER BY n.id)
  )
  FROM new_absence_rows n
  JOIN public.users u ON u.id = n.created_by
  JOIN public.labs l ON l.id = n.leave_lab_id
  WHERE n.title = 'Leave' AND n.leave_report_id IS NOT NULL
    AND n.reported_by = auth.uid()
    AND upper(coalesce(substring(n.description FROM '^\[Type: ([^]]+)\]'), '')) IN ('LEAVE', 'WFO EXCEPTION')
  GROUP BY n.leave_report_id, n.created_by, u.name, u.email, u.employee_id,
    l.name, n.description, n.reported_by_name, n.reported_by_employee_id
  ON CONFLICT (report_id) DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.enqueue_absence_email() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS enqueue_absence_email ON public.tasks;
CREATE TRIGGER enqueue_absence_email AFTER INSERT ON public.tasks
  REFERENCING NEW TABLE AS new_absence_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.enqueue_absence_email();

CREATE OR REPLACE FUNCTION public.expire_absence_email_claims()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE affected integer;
BEGIN
  -- A lost SMTP acknowledgement may mean Gmail already accepted the message.
  -- Hold it for inspection rather than automatically sending a duplicate.
  UPDATE public.absence_email_outbox SET status = 'uncertain', error_code = 'WORKER_INTERRUPTED',
    claim_token = NULL, lease_expires_at = NULL
  WHERE status = 'sending' AND lease_expires_at < now();
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_absence_email(p_id uuid, p_recipient text)
RETURNS SETOF public.absence_email_outbox LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE job public.absence_email_outbox%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.absence_email_settings WHERE singleton AND enabled) THEN RETURN; END IF;
  IF p_recipient IS NULL OR p_recipient !~ '^[A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'
    OR length(p_recipient) > 254 THEN RAISE EXCEPTION 'A fixed recipient email is required.'; END IF;
  -- A conservative cap for the dedicated Gmail account. Excess jobs stay queued.
  PERFORM pg_advisory_xact_lock(734034);
  IF (SELECT count(*) FROM public.absence_email_outbox WHERE
      sent_at > now() - interval '24 hours'
      OR (status = 'sending' AND lease_expires_at > now())
      OR (status = 'uncertain' AND last_attempt_at > now() - interval '24 hours')) >= 100 THEN RETURN; END IF;
  SELECT * INTO job FROM public.absence_email_outbox
    WHERE id = p_id AND status IN ('queued', 'retry') AND next_attempt_at <= now() AND attempts < 5
    FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  IF (SELECT count(*) FROM public.tasks t
      WHERE t.id IN (SELECT value::uuid FROM jsonb_array_elements_text(job.payload->'task_ids'))
        AND t.leave_report_id = job.report_id AND t.created_by = job.subject_id
        AND t.description = job.payload->>'description'
        AND (t.created_at AT TIME ZONE 'UTC')::date BETWEEN
          (job.payload->>'from_date')::date AND (job.payload->>'to_date')::date
    ) <> jsonb_array_length(job.payload->'task_ids') THEN
    UPDATE public.absence_email_outbox SET status = 'cancelled', error_code = 'REPORT_CHANGED_OR_CANCELLED' WHERE id = p_id;
    RETURN;
  END IF;
  RETURN QUERY UPDATE public.absence_email_outbox SET
    status = 'sending', attempts = attempts + 1, claim_token = gen_random_uuid(),
    lease_expires_at = now() + interval '2 minutes',
    last_attempt_at = now(),
    recipient_email = coalesce(recipient_email, lower(p_recipient)), error_code = NULL
    WHERE id = p_id RETURNING *;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_absence_email(
  p_id uuid, p_claim_token uuid, p_status text, p_error_code text DEFAULT NULL, p_message_id text DEFAULT NULL
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE affected integer;
BEGIN
  IF p_status NOT IN ('sent', 'retry', 'failed', 'uncertain') OR p_status IS NULL THEN
    RAISE EXCEPTION 'Invalid delivery result.';
  END IF;
  UPDATE public.absence_email_outbox SET
    status = CASE WHEN p_status = 'retry' AND attempts >= 5 THEN 'failed' ELSE p_status END,
    error_code = left(p_error_code, 80), message_id = left(p_message_id, 255),
    sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE NULL END,
    next_attempt_at = now() + (least(60, power(2, attempts)::integer) * interval '1 minute'),
    claim_token = NULL, lease_expires_at = NULL
  WHERE id = p_id AND status = 'sending' AND claim_token = p_claim_token;
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.expire_absence_email_claims() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_absence_email(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_absence_email(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_absence_email_claims(), public.claim_absence_email(uuid, text),
  public.finish_absence_email(uuid, uuid, text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
