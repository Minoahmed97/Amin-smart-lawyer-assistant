-- Durable AI generation jobs with per-worker fencing.
-- Safe to run when the table already exists: this adds only the lease column/index
-- and does not rewrite or delete existing job records.

BEGIN;

CREATE TABLE IF NOT EXISTS public.app_ai_generation_jobs (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  task_type text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  partial_result text NOT NULL DEFAULT '',
  result text NOT NULL DEFAULT '',
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

ALTER TABLE public.app_ai_generation_jobs
  ADD COLUMN IF NOT EXISTS worker_lease_token uuid;

CREATE INDEX IF NOT EXISTS app_ai_generation_jobs_user_created_idx
  ON public.app_ai_generation_jobs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS app_ai_generation_jobs_status_updated_idx
  ON public.app_ai_generation_jobs (status, updated_at);

ALTER TABLE public.app_ai_generation_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.app_ai_generation_jobs FROM anon, authenticated;
GRANT ALL ON TABLE public.app_ai_generation_jobs TO service_role;

COMMIT;
