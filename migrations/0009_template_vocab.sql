-- 概念收敛：默认模板（原 seed）、模板（原 source pack）。
-- 只改名，不动数据。SQLite 3.25+ 支持 RENAME COLUMN（D1 满足）。
ALTER TABLE site_releases RENAME COLUMN source_sha TO template_sha;
--> statement-breakpoint
ALTER TABLE site_releases RENAME COLUMN seed_sha TO default_template_sha;
--> statement-breakpoint
DROP INDEX IF EXISTS idx_site_releases_tenant_source;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_site_releases_tenant_template ON site_releases (tenant_id, template_sha);
--> statement-breakpoint
ALTER TABLE site_pointer_log RENAME COLUMN from_n TO from_seq;
--> statement-breakpoint
ALTER TABLE site_pointer_log RENAME COLUMN to_n TO to_seq;
