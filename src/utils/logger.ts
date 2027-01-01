// src/utils/logger.ts

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import winston from "winston"
import { loadServerConfig } from "./configHelper.ts"

// dynamic log path (similar to logPath() requirement)
const HOMEDIR = os.homedir()
const LOG_DIR = path.join(HOMEDIR, ".rein")
const LOG_FILE = path.join(LOG_DIR, "log.txt")
export const LOG_FILE_MAX_SIZE = 5 * 1024 * 1024 // 5 MB per file
export const LOG_FILE_MAX_FILES = 5 // Keep at most ~25 MB across rotated logs

// Ensure the log directory exists before Winston tries to open the file
try {
	fs.mkdirSync(LOG_DIR, { recursive: true })
} catch (err: unknown) {
	// If we can't create the log dir, fall back to stderr only — don't crash.
	process.stderr.write(
		`[logger] Failed to create log directory ${LOG_DIR}: ${err instanceof Error ? err.message : String(err)}\n`,
	)
}

// Read verboseLogs flag from server-config.json (defaults to false if missing/unreadable)
const serverConfig = loadServerConfig()
const verboseLogs = serverConfig.verboseLogs === true

/**
 * Creates a size-rotated Winston file transport that also captures uncaught
 * exceptions and unhandled rejections on a single write stream.
 */
export function createFileLogTransport(
	filename = LOG_FILE,
	maxsize = LOG_FILE_MAX_SIZE,
	maxFiles = LOG_FILE_MAX_FILES,
): winston.transports.FileTransportInstance {
	return new winston.transports.File({
		filename,
		maxsize,
		maxFiles,
		tailable: true,
		handleExceptions: true,
		handleRejections: true,
	})
}

// Share one File transport instance so normal logs, exceptions, and rejections
// never race across three separate write streams on the same file.
const fileTransport = createFileLogTransport()

// Ensure the logger handles uncaught exceptions and rejections
const logger = winston.createLogger({
	level: "info",
	format: winston.format.combine(
		winston.format.timestamp({
			format: "YYYY-MM-DD HH:mm:ss",
		}),
		winston.format.errors({ stack: true }),
		winston.format.splat(),
		winston.format.json(),
	),
	defaultMeta: { service: "rein-server" },
	transports: [fileTransport],
})

// Only print to terminal when verboseLogs is explicitly enabled in server-config.json
if (verboseLogs) {
	logger.add(
		new winston.transports.Console({
			format: winston.format.combine(
				winston.format.colorize(),
				winston.format.simple(),
			),
		}),
	)
}

// Optional: Intercept standard console.log and redirect to winston

const serialize = (a: unknown): string => {
	if (typeof a === "string") return a
	if (a instanceof Error) return a.stack || a.message
	try {
		return JSON.stringify(a)
	} catch {
		return String(a)
	}
}

console.log = (...args: unknown[]) => {
	logger.info(args.map(serialize).join(" "))
}

console.error = (...args: unknown[]) => {
	logger.error(args.map(serialize).join(" "))
}

export default logger
