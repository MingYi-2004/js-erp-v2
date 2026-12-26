-- 019: 通聯公告權限（@單位／@all）與發送追蹤已讀／個人已閱收合欄位
-- 請於 Supabase SQL Editor 執行

ALTER TABLE public.staff_members
  ADD COLUMN IF NOT EXISTS can_announce BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE public.staff_members
SET can_announce = TRUE
WHERE is_admin = TRUE OR display_name = '陳明義';

ALTER TABLE public.internal_messages
  ADD COLUMN IF NOT EXISTS read_by TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS dismissed_by TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS done_by TEXT NOT NULL DEFAULT '';
