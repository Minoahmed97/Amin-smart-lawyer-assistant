-- Add runtime diagnostics fields used by the platform's key health panel.
-- Safe additive migration; API credentials remain encrypted in encrypted_key.
ALTER TABLE app_gemini_keys ADD COLUMN IF NOT EXISTS last_model TEXT;
ALTER TABLE app_gemini_keys ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;
ALTER TABLE app_gemini_ocr_keys ADD COLUMN IF NOT EXISTS last_model TEXT;
ALTER TABLE app_gemini_ocr_keys ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;

INSERT INTO app_schema_migrations(version, checksum)
VALUES ('002_gemini_key_runtime_fields', 'add-last-model-and-attempt-at')
ON CONFLICT (version) DO NOTHING;
