import { int, mysqlEnum, mysqlTable, text, timestamp, varchar } from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 * Extend this file with additional tables as your product grows.
 * Columns use camelCase to match both database fields and generated types.
 */
export const users = mysqlTable("users", {
  /**
   * Surrogate primary key. Auto-incremented numeric value managed by the database.
   * Use this for relations between tables.
   */
  id: int("id").autoincrement().primaryKey(),
  /** Manus OAuth identifier (openId) returned from the OAuth callback. Unique per user. */
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/** Temporary app-to-Studio pairing; secrets are persisted only as hashes. */
export const bridgeSessions = mysqlTable("bridge_sessions", {
  id: varchar("id", { length: 36 }).primaryKey(),
  pairingCodeHash: varchar("pairingCodeHash", { length: 64 }).notNull().unique(),
  appTokenHash: varchar("appTokenHash", { length: 64 }).notNull(),
  pluginTokenHash: varchar("pluginTokenHash", { length: 64 }),
  status: mysqlEnum("status", ["waiting", "paired", "revoked"]).default("waiting").notNull(),
  expiresAt: timestamp("expiresAt").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  scanId: varchar("scanId", { length: 36 }),
  scanJson: text("scanJson"),
  scannedAt: timestamp("scannedAt"),
  batchId: varchar("batchId", { length: 36 }),
  mappingsJson: text("mappingsJson"),
  sentAt: timestamp("sentAt"),
  appliedAt: timestamp("appliedAt"),
});

export type BridgeSession = typeof bridgeSessions.$inferSelect;
