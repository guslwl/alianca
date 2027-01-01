-- Up Migration
-- Temporary test migration to verify bundling and execution in production builds. Remove after validation.
CREATE TABLE IF NOT EXISTS _test_migration (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Down Migration
DROP TABLE IF EXISTS _test_migration;
