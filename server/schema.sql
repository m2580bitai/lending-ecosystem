-- One schema per module: they share no tables, so any module can be moved to its own database later.
-- Records are JSON documents keyed by workspace, collection and id.
DO $$
DECLARE m text;
BEGIN
  FOREACH m IN ARRAY ARRAY['platform','crm','los','lms','collections'] LOOP
    EXECUTE format('CREATE SCHEMA IF NOT EXISTS %I', m);
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I.records (
      tenant text NOT NULL, coll text NOT NULL, id text NOT NULL, data jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant, coll, id))', m);
    EXECUTE format('CREATE INDEX IF NOT EXISTS records_data ON %I.records USING gin (data jsonb_path_ops)', m);
    -- Isolation in the database itself: a transaction reads only the workspace it was opened for.
    EXECUTE format('ALTER TABLE %I.records ENABLE ROW LEVEL SECURITY', m);
    EXECUTE format('ALTER TABLE %I.records FORCE ROW LEVEL SECURITY', m);
    EXECUTE format('DROP POLICY IF EXISTS own_workspace ON %I.records', m);
    EXECUTE format('CREATE POLICY own_workspace ON %I.records USING (tenant = ''_'' OR tenant = current_setting(''app.tenant'', true))', m);
  END LOOP;
END $$;

-- The ledger and the audit trail can be added to, never changed.
CREATE OR REPLACE FUNCTION platform.append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.coll IN ('journals', 'audit') THEN RAISE EXCEPTION '% entries cannot be changed', OLD.coll; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
DROP TRIGGER IF EXISTS append_only ON lms.records;
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON lms.records FOR EACH ROW EXECUTE FUNCTION platform.append_only();
DROP TRIGGER IF EXISTS append_only ON platform.records;
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON platform.records FOR EACH ROW EXECUTE FUNCTION platform.append_only();

CREATE TABLE IF NOT EXISTS platform.sessions (
  token_hash text PRIMARY KEY, tenant text NOT NULL, user_id text NOT NULL, email text NOT NULL, epoch int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS platform.files (
  id text PRIMARY KEY, tenant text NOT NULL, app_id text NOT NULL, name text NOT NULL, mime text NOT NULL, size int NOT NULL,
  uploaded_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
-- Used when FILES_DIR is not set, for hosts without a permanent disk.
CREATE TABLE IF NOT EXISTS platform.file_data (id text PRIMARY KEY REFERENCES platform.files(id) ON DELETE CASCADE, body bytea NOT NULL);
