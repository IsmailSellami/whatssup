-- ============================================================
-- Wake the WhatsApp Worker instantly when Electron inserts a
-- notification, using PostgreSQL LISTEN/NOTIFY instead of the
-- Supabase Realtime WebSocket.
--
-- Why: the Worker runs on a 128 MB container (Deplexo Free). The
-- Realtime client cost ~7 MB of dependency/image weight and one
-- extra long-lived socket. LISTEN/NOTIFY travels over the same
-- DATABASE_URL the Worker already uses (verified working through
-- the Supabase pooler in session mode), so no extra host, port
-- or dependency is needed.
--
-- The Worker also keeps its 60 s safety sweep, so if this trigger
-- is missing delivery still happens — just up to 60 s later.
--
-- Idempotent: safe to run multiple times.
-- Run in the Supabase Dashboard (SQL editor):
--   npx prisma db execute --file supabase/migration_notify_trigger.sql
-- ============================================================

-- The channel name is a hard constant on both sides of the wire.
-- It must stay in sync with `notifyChannel` in worker/src/config.js.
-- Do not make it configurable: a silent mismatch would disable
-- instant delivery with no error.
create or replace function public.notify_worker_of_new_notification()
returns trigger
language plpgsql
as $$
begin
  -- Payload is the row id only: the Worker re-reads the row from the
  -- queue, exactly like the old realtime handler did.
  perform pg_notify('whatssup_notifications', new.id::text);
  return new;
end;
$$;

drop trigger if exists trg_notifications_notify_worker on public.notifications;

create trigger trg_notifications_notify_worker
after insert on public.notifications
for each row
execute function public.notify_worker_of_new_notification();

-- Confirm:
--   select tgname, tgenabled from pg_trigger
--    where tgrelid = 'public.notifications'::regclass;