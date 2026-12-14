PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_site_releases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`tenant_id` text DEFAULT '' NOT NULL,
	`seq` integer NOT NULL,
	`source_sha` text DEFAULT '' NOT NULL,
	`manifest` text DEFAULT '' NOT NULL,
	`template_sha` text DEFAULT '' NOT NULL,
	`settings_sha` text DEFAULT '' NOT NULL,
	`output_sha` text NOT NULL,
	`default_template_sha` text DEFAULT '' NOT NULL,
	`files` integer NOT NULL,
	`bytes` integer NOT NULL,
	`idem_key` text DEFAULT '' NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_site_releases`("id", "tenant_id", "seq", "source_sha", "manifest", "template_sha", "settings_sha", "output_sha", "default_template_sha", "files", "bytes", "idem_key", "created_by", "created_at") SELECT "id", "tenant_id", "seq", "source_sha", "manifest", "template_sha", "settings_sha", "output_sha", "default_template_sha", "files", "bytes", "idem_key", "created_by", "created_at" FROM `site_releases`;--> statement-breakpoint
DROP TABLE `site_releases`;--> statement-breakpoint
ALTER TABLE `__new_site_releases` RENAME TO `site_releases`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_site_releases_tenant_seq` ON `site_releases` (`tenant_id`,`seq`);--> statement-breakpoint
CREATE INDEX `idx_site_releases_tenant_template` ON `site_releases` (`tenant_id`,`template_sha`);