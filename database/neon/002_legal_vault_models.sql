-- Encrypted legal template vault for the single owner account.
CREATE TABLE IF NOT EXISTS app_legal_vault_models (
  id TEXT PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES app_owner(id),
  encrypted_payload TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(owner_id,id)
);
CREATE INDEX IF NOT EXISTS app_legal_vault_models_owner_updated_idx ON app_legal_vault_models(owner_id,updated_at DESC);
INSERT INTO app_schema_migrations(version,checksum) VALUES ('002_legal_vault_models','encrypted-owner-legal-vault-models') ON CONFLICT(version) DO NOTHING;
