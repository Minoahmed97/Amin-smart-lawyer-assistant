-- Neon central schema for Amin Smart Legal Assistant
-- Applied and verified on Neon preview branch br-flat-bar-blm4vmbu.
-- Deliberately excludes credits, recharge codes, packages, legacy Google settings,
-- account credentials, and Neon Auth (the existing Vercel-env login is retained).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS app_owner (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_key TEXT NOT NULL UNIQUE DEFAULT 'primary',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO app_owner(owner_key) VALUES ('primary') ON CONFLICT (owner_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS app_ai_generation_jobs (
  id TEXT PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  task_type TEXT NOT NULL,
  payload_encrypted TEXT NOT NULL,
  payload_iv TEXT,
  payload_tag TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','cancelled')),
  stage TEXT,
  progress SMALLINT NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  partial_result TEXT,
  result TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  queue_message_id TEXT,
  idempotency_key TEXT,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS app_ai_jobs_owner_created_idx ON app_ai_generation_jobs(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS app_ai_jobs_queue_idx ON app_ai_generation_jobs(status, available_at) WHERE status IN ('queued','running');
CREATE UNIQUE INDEX IF NOT EXISTS app_ai_jobs_idempotency_idx ON app_ai_generation_jobs(owner_id,idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS app_private_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  job_id TEXT REFERENCES app_ai_generation_jobs(id) ON DELETE SET NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0),
  blob_pathname TEXT NOT NULL UNIQUE,
  blob_url TEXT,
  checksum_sha256 TEXT,
  page_number INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'stored' CHECK (status IN ('pending','stored','processing','completed','failed','deleted')),
  extracted_text TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_private_files_job_idx ON app_private_files(job_id,sort_order);

CREATE TABLE IF NOT EXISTS app_gemini_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  encrypted_key TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  label TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'unknown',
  last_checked_at TIMESTAMPTZ,
  last_error TEXT,
  last_used_at TIMESTAMPTZ,
  success_count BIGINT NOT NULL DEFAULT 0,
  failure_count BIGINT NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(owner_id,key_fingerprint)
);

CREATE TABLE IF NOT EXISTS app_gemini_ocr_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  encrypted_key TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  label TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'unknown',
  last_checked_at TIMESTAMPTZ,
  last_error TEXT,
  last_used_at TIMESTAMPTZ,
  success_count BIGINT NOT NULL DEFAULT 0,
  failure_count BIGINT NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(owner_id,key_fingerprint)
);

CREATE TABLE IF NOT EXISTS app_platform_settings (
  setting_key TEXT PRIMARY KEY,
  encrypted_value TEXT,
  json_value JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  endpoint TEXT NOT NULL UNIQUE,
  subscription JSONB NOT NULL,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_success_at TIMESTAMPTZ,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS legal_case_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  case_id TEXT NOT NULL,
  case_data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(owner_id,case_id)
);

CREATE TABLE IF NOT EXISTS app_community_reviews (
  id TEXT PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  author_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'محامٍ',
  governorate TEXT NOT NULL DEFAULT 'القاهرة',
  type TEXT NOT NULL DEFAULT 'review',
  rating SMALLINT NOT NULL DEFAULT 5 CHECK (rating BETWEEN 1 AND 5),
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_community_reviews_created_idx ON app_community_reviews(created_at DESC);

CREATE TABLE IF NOT EXISTS app_broadcast_announcements (
  id TEXT PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'info',
  action_text TEXT NOT NULL DEFAULT '',
  action_url TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_rate_limits (
  scope TEXT NOT NULL,
  subject_hash TEXT NOT NULL,
  window_started_at TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(scope,subject_hash,window_started_at)
);
CREATE INDEX IF NOT EXISTS app_rate_limits_updated_idx ON app_rate_limits(updated_at);

CREATE TABLE IF NOT EXISTS app_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'system',
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_audit_events_created_idx ON app_audit_events(created_at DESC);

CREATE TABLE IF NOT EXISTS app_schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  checksum TEXT
);
INSERT INTO app_schema_migrations(version, checksum)
VALUES ('001_initial_schema', 'initial-central-neon-schema')
ON CONFLICT (version) DO NOTHING;
