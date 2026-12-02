CREATE TABLE `resend_events` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`outcome` text DEFAULT 'processed' NOT NULL,
	`processed_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `waitlist_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`email` text NOT NULL,
	`customer_name` text NOT NULL,
	`seq` integer NOT NULL,
	`status` text DEFAULT 'waiting' NOT NULL,
	`reservation_id` text,
	`offer_expires_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reservation_id`) REFERENCES `reservations`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "waitlist_entries_status_check" CHECK("waitlist_entries"."status" in ('waiting', 'offered', 'done', 'missed', 'left'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `waitlist_entries_event_seq_unique` ON `waitlist_entries` (`event_id`,`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `waitlist_entries_active_email_unique` ON `waitlist_entries` (`event_id`,`email`) WHERE "waitlist_entries"."status" in ('waiting', 'offered');--> statement-breakpoint
CREATE INDEX `waitlist_entries_queue_idx` ON `waitlist_entries` (`event_id`,`status`,`seq`);--> statement-breakpoint
CREATE INDEX `waitlist_entries_reservation_id_idx` ON `waitlist_entries` (`reservation_id`);