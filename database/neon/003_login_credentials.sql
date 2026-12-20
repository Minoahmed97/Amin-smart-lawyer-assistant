-- One-owner login credentials for the personal deployment.
-- Passwords are stored only as scrypt hashes with per-account random salts.
CREATE TABLE IF NOT EXISTS app_login_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL UNIQUE REFERENCES app_owner(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_kdf TEXT NOT NULL DEFAULT 'scrypt',
  password_kdf_params JSONB NOT NULL DEFAULT '{"N":32768,"r":8,"p":1,"keylen":64}'::jsonb,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  initialized_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  password_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT app_login_credentials_username_normalized CHECK (username = lower(btrim(username))),
  CONSTRAINT app_login_credentials_password_hash_format CHECK (password_hash ~ '^[a-f0-9]{128}$'),
  CONSTRAINT app_login_credentials_password_salt_format CHECK (password_salt ~ '^[a-f0-9]{64}$'),
  CONSTRAINT app_login_credentials_kdf_supported CHECK (password_kdf = 'scrypt')
);
CREATE INDEX IF NOT EXISTS app_login_credentials_enabled_idx
  ON app_login_credentials(is_enabled) WHERE is_enabled = TRUE;
INSERT INTO app_schema_migrations(version, checksum)
VALUES ('003_neon_login_credentials', 'single-owner-scrypt-login-credentials-v1')
ON CONFLICT (version) DO NOTHING;
