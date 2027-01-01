import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import winston from "winston"

const originalConsoleLog = console.log
const originalConsoleError = console.error

function closeLogger(logger: winston.Logger): Promise<void> {
	return new Promise((resolve) => {
		logger.exceptions.unhandle()
		logger.rejections.unhandle()
		logger.once("finish", () => resolve())
		logger.end()
	})
}

describe("logger", () => {
	let tmpDir: string
	let activeLoggers: winston.Logger[]

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-logger-"))
		activeLoggers = []
		vi.resetModules()
	})

	afterEach(async () => {
		console.log = originalConsoleLog
		console.error = originalConsoleError
		await Promise.all(activeLoggers.map((l) => closeLogger(l)))
		vi.restoreAllMocks()
		fs.rmSync(tmpDir, { recursive: true, force: true })
	})

	it("configures one shared rotated file transport and handles exceptions/rejections", async () => {
		vi.spyOn(os, "homedir").mockReturnValue(tmpDir)
		vi.doMock("@/utils/configHelper.ts", () => ({
			loadServerConfig: () => ({ verboseLogs: false }),
		}))

		const exceptionsBefore = process.listenerCount("uncaughtException")
		const rejectionsBefore = process.listenerCount("unhandledRejection")

		const mod = await import("@/utils/logger.ts")
		activeLoggers.push(mod.default)

		const fileTransports = mod.default.transports.filter(
			(t): t is winston.transports.FileTransportInstance =>
				t instanceof winston.transports.File,
		)
		expect(fileTransports).toHaveLength(1)

		const [transport] = fileTransports
		expect(mod.default.transports).toEqual([transport])
		expect(transport.maxsize).toBe(mod.LOG_FILE_MAX_SIZE)
		expect(transport.maxFiles).toBe(mod.LOG_FILE_MAX_FILES)
		expect(transport.tailable).toBe(true)
		expect(transport.handleExceptions).toBe(true)
		expect(transport.handleRejections).toBe(true)
		expect(process.listenerCount("uncaughtException")).toBe(
			exceptionsBefore + 1,
		)
		expect(process.listenerCount("unhandledRejection")).toBe(
			rejectionsBefore + 1,
		)

		console.log("hello from console.log")
		console.error("hello from console.error")
		await closeLogger(mod.default)
		activeLoggers = []

		expect(process.listenerCount("uncaughtException")).toBe(exceptionsBefore)
		expect(process.listenerCount("unhandledRejection")).toBe(rejectionsBefore)

		const logFile = path.join(tmpDir, ".rein", "log.txt")
		const content = fs.readFileSync(logFile, "utf-8")
		expect(content).toContain("hello from console.log")
		expect(content).toContain("hello from console.error")
	})

	it("rotates log files and enforces maxFiles when maxsize is exceeded", async () => {
		vi.spyOn(os, "homedir").mockReturnValue(tmpDir)
		vi.doMock("@/utils/configHelper.ts", () => ({
			loadServerConfig: () => ({ verboseLogs: false }),
		}))

		const mod = await import("@/utils/logger.ts")
		activeLoggers.push(mod.default)

		const rotatedDir = path.join(tmpDir, "rotated")
		fs.mkdirSync(rotatedDir, { recursive: true })
		const logFile = path.join(rotatedDir, "log.txt")
		const transport = mod.createFileLogTransport(logFile, 200, 3)

		let openCount = 0
		transport.on("open", () => {
			openCount++
		})

		const testLogger = winston.createLogger({
			level: "info",
			format: winston.format.json(),
			transports: [transport],
		})
		activeLoggers.push(testLogger)

		await vi.waitFor(() => expect(openCount).toBeGreaterThanOrEqual(1))

		// Each JSON entry is >130 bytes, so two entries exceed maxsize=200 and rotate.
		for (let round = 1; round <= 3; round++) {
			const targetOpens = round + 1
			testLogger.info(`round-${round}-a-${"x".repeat(120)}`)
			testLogger.info(`round-${round}-b-${"x".repeat(120)}`)
			await vi.waitFor(() =>
				expect(openCount).toBeGreaterThanOrEqual(targetOpens),
			)
		}

		// Write one entry into the newly opened active log.txt after rotation.
		testLogger.info("after-rotation")
		await closeLogger(testLogger)
		activeLoggers = activeLoggers.filter((l) => l !== testLogger)

		const files = fs.readdirSync(rotatedDir).sort()
		expect(files).toEqual(["log.txt", "log1.txt", "log2.txt"])
		expect(files).not.toContain("log3.txt")
		expect(fs.readFileSync(logFile, "utf-8")).toContain("after-rotation")
		for (const file of files) {
			expect(fs.statSync(path.join(rotatedDir, file)).size).toBeGreaterThan(0)
		}
	})
})
