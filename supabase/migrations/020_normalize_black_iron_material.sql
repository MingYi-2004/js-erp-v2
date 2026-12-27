-- 020_normalize_black_iron_material.sql
-- 統一產品型錄材質分類欄：將「鐵製」正規化為「黑鐵製」（品名 spec_summary 維持上華原檔不更動）
-- 程式碼所有篩選仍保留 ["鐵製", "黑鐵製"] 雙向綁定，杜絕未來新料匯入漏撈

UPDATE product_catalog
SET material = '黑鐵製'
WHERE material = '鐵製';
