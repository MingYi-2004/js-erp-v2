CREATE TABLE IF NOT EXISTS stocktake_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  scope_mode TEXT NOT NULL DEFAULT 'accessories_light',
  created_by TEXT NOT NULL DEFAULT '',
  confirmed_by TEXT NOT NULL DEFAULT '',
  confirmed_at TIMESTAMPTZ,
  applied_by TEXT NOT NULL DEFAULT '',
  applied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stocktake_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES stocktake_sessions(id) ON DELETE CASCADE,
  group_name TEXT NOT NULL,
  default_site_code TEXT NOT NULL DEFAULT 'JS1',
  member_names TEXT[] NOT NULL DEFAULT '{}',
  leader_names TEXT[] NOT NULL DEFAULT '{}',
  is_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  confirmed_by TEXT NOT NULL DEFAULT '',
  confirmed_at TIMESTAMPTZ,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stocktake_groups_session
  ON stocktake_groups (session_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS stocktake_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES stocktake_sessions(id) ON DELETE CASCADE,
  group_id UUID REFERENCES stocktake_groups(id) ON DELETE SET NULL,
  group_name TEXT NOT NULL DEFAULT '',
  site_code TEXT NOT NULL DEFAULT 'JS1',
  sku TEXT NOT NULL DEFAULT '',
  spec_summary TEXT NOT NULL DEFAULT '',
  nature TEXT NOT NULL DEFAULT '',
  attribute TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '只',
  is_unlisted BOOLEAN NOT NULL DEFAULT FALSE,
  qty INTEGER NOT NULL DEFAULT 0,
  original_qty INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  counted_by TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  is_checked BOOLEAN NOT NULL DEFAULT FALSE,
  checked_by TEXT NOT NULL DEFAULT '',
  checked_at TIMESTAMPTZ,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stocktake_entries_session
  ON stocktake_entries (session_id, is_deleted, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stocktake_entries_group
  ON stocktake_entries (group_id, is_deleted, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stocktake_entries_sku
  ON stocktake_entries (session_id, sku, site_code);

CREATE TABLE IF NOT EXISTS stocktake_entry_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES stocktake_sessions(id) ON DELETE CASCADE,
  entry_id UUID NOT NULL REFERENCES stocktake_entries(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  actor_name TEXT NOT NULL DEFAULT '',
  prev_qty INTEGER,
  next_qty INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stocktake_entry_logs_entry
  ON stocktake_entry_logs (entry_id, created_at DESC);

ALTER TABLE stocktake_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE stocktake_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE stocktake_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE stocktake_entry_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'stocktake_sessions'
      AND policyname = 'stocktake_sessions_authenticated_read'
  ) THEN
    CREATE POLICY "stocktake_sessions_authenticated_read"
      ON stocktake_sessions
      FOR SELECT
      USING (auth.role() = 'authenticated');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'stocktake_groups'
      AND policyname = 'stocktake_groups_authenticated_read'
  ) THEN
    CREATE POLICY "stocktake_groups_authenticated_read"
      ON stocktake_groups
      FOR SELECT
      USING (auth.role() = 'authenticated');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'stocktake_entries'
      AND policyname = 'stocktake_entries_authenticated_read'
  ) THEN
    CREATE POLICY "stocktake_entries_authenticated_read"
      ON stocktake_entries
      FOR SELECT
      USING (auth.role() = 'authenticated');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'stocktake_entry_logs'
      AND policyname = 'stocktake_entry_logs_authenticated_read'
  ) THEN
    CREATE POLICY "stocktake_entry_logs_authenticated_read"
      ON stocktake_entry_logs
      FOR SELECT
      USING (auth.role() = 'authenticated');
  END IF;
END $$;
