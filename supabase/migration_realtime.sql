-- ============================================================
-- Enable Supabase Realtime for the `notifications` bridge table.
-- The WhatsApp Worker subscribes to INSERT events so it picks up
-- `pending` rows the moment Electron writes them.
-- Idempotent: safe to run multiple times.
-- Run in the Supabase Dashboard (SQL editor) or apply with:
--   npx prisma db execute --file supabase/migration_realtime.sql
-- or from this repo:
--   node -e "..."   (see README)
-- ============================================================

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'notifications'
  ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end;
$$;

-- Confirm:
-- SELECT * FROM pg_publication_tables
--  WHERE pubname = 'supabase_realtime' AND tablename = 'notifications';