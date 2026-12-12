-- 输出侧命名：产物 → 输出（artifact → output）。
-- 只改名，不动数据。SQLite 3.25+ 支持 RENAME COLUMN（D1 满足）。
ALTER TABLE site_releases RENAME COLUMN artifact_sha TO output_sha;
