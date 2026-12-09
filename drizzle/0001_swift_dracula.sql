CREATE TABLE `bridge_sessions` (
	`id` varchar(36) NOT NULL,
	`pairingCodeHash` varchar(64) NOT NULL,
	`appTokenHash` varchar(64) NOT NULL,
	`pluginTokenHash` varchar(64),
	`status` enum('waiting','paired','revoked') NOT NULL DEFAULT 'waiting',
	`expiresAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`batchId` varchar(36),
	`mappingsJson` text,
	`sentAt` timestamp,
	`appliedAt` timestamp,
	CONSTRAINT `bridge_sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `bridge_sessions_pairingCodeHash_unique` UNIQUE(`pairingCodeHash`)
);
