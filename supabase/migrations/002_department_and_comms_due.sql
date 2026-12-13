-- ============================================================================
-- 靖聖 V2 輔助型 ERP — 增量遷移 (002)
-- 1. user_profiles 新增所屬單位 (department)，供權限管理設定與通聯分類用
-- 2. internal_messages 新增到期日、時段(上午/下午/指定時間)、多人指派陣列
-- 3. get_catalog_facets RPC：黑鐵製=鐵製，依目前篩選條件即時回傳動態下拉選項
-- ============================================================================

ALTER TABLE user_profiles
  ADD COLUMN IF NOT EXISTS department TEXT NOT NULL DEFAULT '未分類';

ALTER TABLE internal_messages
  ADD COLUMN IF NOT EXISTS due_date DATE,
  ADD COLUMN IF NOT EXISTS due_period TEXT CHECK (due_period IN ('不限', '上午', '下午', '指定時間')),
  ADD COLUMN IF NOT EXISTS due_time TEXT,
  ADD COLUMN IF NOT EXISTS recipient_names TEXT[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION get_catalog_facets(
  p_nature          TEXT DEFAULT NULL,
  p_hidden_natures  TEXT[] DEFAULT NULL,
  p_attribute       TEXT DEFAULT NULL,
  p_material        TEXT DEFAULT NULL,
  p_w1              TEXT DEFAULT NULL,
  p_h               TEXT DEFAULT NULL,
  p_body_thickness  TEXT DEFAULT NULL,
  p_stockable_only  BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
AS $$
DECLARE
  v_result JSONB;
BEGIN
  WITH base AS (
    SELECT
      CASE WHEN attribute = '' THEN '-' ELSE attribute END AS attr_val,
      CASE
        WHEN material IN ('鐵製', '黑鐵製') THEN '鐵製'
        WHEN material IN ('鋁製', '鍍鋅製', '不鏽鋼製', '銅製') THEN material
        WHEN material = '' THEN '-'
        ELSE '其他'
      END AS mat_group,
      CASE WHEN w1_label = '' THEN '-' ELSE w1_label END AS w1_val,
      CASE WHEN h_label = '' THEN '-' ELSE h_label END AS h_val,
      CASE WHEN body_thickness = '' THEN '-' ELSE body_thickness END AS thick_val
    FROM product_catalog
    WHERE is_disabled = FALSE
      AND (NOT p_stockable_only OR is_stockable = TRUE)
      AND (p_nature IS NULL OR p_nature = '' OR nature = p_nature)
      AND (
        (p_nature IS NOT NULL AND p_nature <> '')
        OR p_hidden_natures IS NULL
        OR cardinality(p_hidden_natures) = 0
        OR NOT (nature = ANY(p_hidden_natures))
      )
  )
  SELECT jsonb_build_object(
    'attributes', COALESCE((
      SELECT jsonb_agg(DISTINCT attr_val) FROM base
      WHERE (p_material IS NULL OR p_material = '' OR mat_group = p_material)
        AND (p_w1 IS NULL OR p_w1 = '' OR w1_val = p_w1)
        AND (p_h IS NULL OR p_h = '' OR h_val = p_h)
        AND (p_body_thickness IS NULL OR p_body_thickness = '' OR thick_val = p_body_thickness)
    ), '[]'::jsonb),
    'materials', COALESCE((
      SELECT jsonb_agg(DISTINCT mat_group) FROM base
      WHERE (p_attribute IS NULL OR p_attribute = '' OR attr_val = p_attribute)
        AND (p_w1 IS NULL OR p_w1 = '' OR w1_val = p_w1)
        AND (p_h IS NULL OR p_h = '' OR h_val = p_h)
        AND (p_body_thickness IS NULL OR p_body_thickness = '' OR thick_val = p_body_thickness)
    ), '[]'::jsonb),
    'w1List', COALESCE((
      SELECT jsonb_agg(DISTINCT w1_val) FROM base
      WHERE (p_attribute IS NULL OR p_attribute = '' OR attr_val = p_attribute)
        AND (p_material IS NULL OR p_material = '' OR mat_group = p_material)
        AND (p_h IS NULL OR p_h = '' OR h_val = p_h)
        AND (p_body_thickness IS NULL OR p_body_thickness = '' OR thick_val = p_body_thickness)
    ), '[]'::jsonb),
    'hList', COALESCE((
      SELECT jsonb_agg(DISTINCT h_val) FROM base
      WHERE (p_attribute IS NULL OR p_attribute = '' OR attr_val = p_attribute)
        AND (p_material IS NULL OR p_material = '' OR mat_group = p_material)
        AND (p_w1 IS NULL OR p_w1 = '' OR w1_val = p_w1)
        AND (p_body_thickness IS NULL OR p_body_thickness = '' OR thick_val = p_body_thickness)
    ), '[]'::jsonb),
    'thickList', COALESCE((
      SELECT jsonb_agg(DISTINCT thick_val) FROM base
      WHERE (p_attribute IS NULL OR p_attribute = '' OR attr_val = p_attribute)
        AND (p_material IS NULL OR p_material = '' OR mat_group = p_material)
        AND (p_w1 IS NULL OR p_w1 = '' OR w1_val = p_w1)
        AND (p_h IS NULL OR p_h = '' OR h_val = p_h)
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;
