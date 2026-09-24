-- ============================================================
-- Whatssup Worker: add updated_at to notifications
-- Used to reclaim rows stuck in 'sending' (hung sends, crashes)
-- without waiting for a restart. Safe to run multiple times.
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'updated_at'
  ) THEN
    ALTER TABLE public.notifications
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
  END IF;
END $$;