-- ============================================================
-- Persistent Baileys auth storage for the WhatsApp Worker.
-- Used when SESSION_STORAGE=postgres (e.g. on Render Free where
-- the filesystem is ephemeral and local file sessions would be
-- lost on every restart/spin-down).
-- Idempotent: safe to run multiple times.
-- Run in the Supabase Dashboard (SQL editor):
--   npx prisma db execute --file supabase/migration_session_auth.sql
-- ============================================================

CREATE TABLE IF NOT EXISTS public.whatssup_session (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The Worker writes rows through the service-role / DATABASE_URL pool
-- (no RLS policies defined here; the table is not exposed to the API).
-- Optional: REVOKE so only the worker's role can touch it.
-- GRANT / REVOKE as needed for your project's role model.