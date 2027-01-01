ALTER TABLE `jobs` ADD `canonical_url` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `normalized_key` text;--> statement-breakpoint
CREATE INDEX `idx_jobs_updated_at` ON `jobs` (`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_jobs_job_url` ON `jobs` (`job_url`);--> statement-breakpoint
CREATE INDEX `idx_jobs_canonical_url` ON `jobs` (`canonical_url`);--> statement-breakpoint
CREATE INDEX `idx_jobs_normalized_key` ON `jobs` (`normalized_key`);--> statement-breakpoint
CREATE INDEX `idx_jobs_follow_up` ON `jobs` (`status`,`follow_up_done`,`follow_up_date`);--> statement-breakpoint
CREATE INDEX `idx_stage_events_created_at` ON `stage_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_stage_events_job_stage_created` ON `stage_events` (`job_id`,`stage`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_stage_events_stage_job` ON `stage_events` (`stage`,`job_id`);