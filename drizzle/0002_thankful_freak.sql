ALTER TABLE `bridge_sessions` ADD `scanId` varchar(36);--> statement-breakpoint
ALTER TABLE `bridge_sessions` ADD `scanJson` text;--> statement-breakpoint
ALTER TABLE `bridge_sessions` ADD `scannedAt` timestamp;