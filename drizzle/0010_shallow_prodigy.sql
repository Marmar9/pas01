CREATE TABLE `partner_events` (
	`id` text PRIMARY KEY NOT NULL,
	`partner_id` text NOT NULL,
	`reservation_id` text NOT NULL,
	`type` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`reservation_id`) REFERENCES `reservations`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "partner_events_type_check" CHECK("partner_events"."type" in ('ticket.purchased', 'reservation.expired'))
);
--> statement-breakpoint
CREATE INDEX `partner_events_partner_id_idx` ON `partner_events` (`partner_id`);--> statement-breakpoint
CREATE INDEX `partner_events_reservation_id_idx` ON `partner_events` (`reservation_id`);--> statement-breakpoint
CREATE TABLE `partner_webhooks` (
	`id` text PRIMARY KEY NOT NULL,
	`partner_id` text NOT NULL,
	`url` text NOT NULL,
	`secret` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `partner_webhooks_partner_id_idx` ON `partner_webhooks` (`partner_id`);--> statement-breakpoint
CREATE INDEX `partner_webhooks_active_idx` ON `partner_webhooks` (`partner_id`,`active`);--> statement-breakpoint
ALTER TABLE `reservations` ADD `partner_id` text;--> statement-breakpoint
CREATE INDEX `reservations_partner_id_idx` ON `reservations` (`partner_id`);