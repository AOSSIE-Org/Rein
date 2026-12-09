import { Readable, Writable } from "node:stream"
import type { IncomingMessage, ServerResponse } from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/server/tokenStore.ts", () => ({
	isKnownToken: (token: string) => token === "paired-token",
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

interface RequestOptions {
	token?: string
	origin?: string
	host?: string
	headers?: Record<string, string>
	encrypted?: boolean
	contentLength?: number
}

class MemoryResponse extends Writable {
	statusCode = 0
	private readonly chunks: Buffer[] = []

	writeHead(status: number) {
		this.statusCode = status
		return this
	}

	get body(): Record<string, unknown> {
		return JSON.parse(Buffer.concat(this.chunks).toString("utf8")) as Record<
			string,
			unknown
		>
	}

	_write(
		chunk: Buffer | string,
		_encoding: BufferEncoding,
		callback: (error?: Error | null) => void,
	): void {
		this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
		callback()
	}
}

function request(
	body: Record<string, unknown>,
	remoteAddress: string,
	options: RequestOptions = {},
): IncomingMessage {
	const req = Readable.from([Buffer.from(JSON.stringify(body))]) as Readable &
		Partial<IncomingMessage>
	const headers: Record<string, string> = {
		host: options.host ?? "localhost",
		...options.headers,
	}
	if (options.token) headers.authorization = `Bearer ${options.token}`
	if (options.origin) headers.origin = options.origin
	if (options.contentLength !== undefined) {
		headers["content-length"] = String(options.contentLength)
	}
	Object.assign(req, {
		url: "/api/config",
		headers,
		socket: { remoteAddress, encrypted: options.encrypted ?? false },
	})
	return req as IncomingMessage
}

function asResponse(response: MemoryResponse): ServerResponse {
	return response as unknown as ServerResponse
}

describe("config upload directory access", () => {
	let tempDir: string
	let previousDataDir: string | undefined
	let loadServerConfig: typeof import("@/utils/configHelper.ts").loadServerConfig
	let saveServerConfig: typeof import("@/utils/configHelper.ts").saveServerConfig
	let handleConfigUpdate: typeof import("@/server/signalling/handlers/config.ts").handleConfigUpdate

	beforeEach(async () => {
		previousDataDir = process.env.REIN_DATA_DIR
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-config-share-"))
		process.env.REIN_DATA_DIR = tempDir
		vi.resetModules()
		;({ loadServerConfig, saveServerConfig } = await import(
			"@/utils/configHelper.ts"
		))
		;({ handleConfigUpdate } = await import(
			"@/server/signalling/handlers/config.ts"
		))
		saveServerConfig({ uploadDir: path.join(tempDir, "initial-share") })
	})

	afterEach(() => {
		vi.restoreAllMocks()
		if (previousDataDir === undefined) delete process.env.REIN_DATA_DIR
		else process.env.REIN_DATA_DIR = previousDataDir
		vi.resetModules()
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	const runUpdate = async (
		body: Record<string, unknown>,
		remoteAddress: string,
		options: RequestOptions = {
			token: "paired-token",
			origin: "http://localhost",
		},
	) => {
		const response = new MemoryResponse()
		const updateRuntimeConfig = vi.fn()
		const restartServer = vi.fn(async () => {})
		await handleConfigUpdate(
			request(body, remoteAddress, options),
			asResponse(response),
			{
				updateRuntimeConfig,
				restartServer,
			},
		)
		return { response, updateRuntimeConfig, restartServer }
	}

	it.each(["/", path.resolve(os.tmpdir())])(
		"rejects a paired remote client's attempt to change uploadDir to %s",
		async (target) => {
			const originalUploadDir = loadServerConfig().uploadDir
			const { response, updateRuntimeConfig } = await runUpdate(
				{ uploadDir: target, sensitivity: 0.5 },
				"192.168.1.20",
			)

			expect(response.statusCode).toBe(403)
			expect(loadServerConfig().uploadDir).toBe(originalUploadDir)
			expect(updateRuntimeConfig).not.toHaveBeenCalled()
		},
	)

	it("allows paired remote clients to save other settings while retaining the share path", async () => {
		const originalUploadDir = loadServerConfig().uploadDir
		const { response } = await runUpdate(
			{ uploadDir: originalUploadDir, streamQuality: "quality" },
			"192.168.1.20",
		)

		expect(response.statusCode).toBe(200)
		expect(loadServerConfig().uploadDir).toBe(originalUploadDir)
		expect(loadServerConfig().streamQuality).toBe("quality")
	})

	it("allows a local user to change the shared directory", async () => {
		const target = path.join(tempDir, "new-share")
		const { response, restartServer } = await runUpdate(
			{ uploadDir: target },
			"127.0.0.1",
		)

		expect(response.statusCode).toBe(200)
		expect(loadServerConfig().uploadDir).toBe(target)
		expect(fs.statSync(target).isDirectory()).toBe(true)
		expect(restartServer).not.toHaveBeenCalled()
	})

	it("accepts an unchanged stored framerate outside the new-value allowlist", async () => {
		saveServerConfig({ framerate: 50, streamQuality: "performance" })
		const { response, restartServer } = await runUpdate(
			{ framerate: 50, streamQuality: "quality" },
			"127.0.0.1",
		)

		expect(response.statusCode).toBe(200)
		expect(loadServerConfig().framerate).toBe(50)
		expect(loadServerConfig().streamQuality).toBe("quality")
		expect(restartServer).toHaveBeenCalledOnce()
	})

	it("compares restart-sensitive settings with config refreshed after directory creation", async () => {
		saveServerConfig({ framerate: 30 })
		const target = path.join(tempDir, "delayed-share")
		const realMkdir = fs.promises.mkdir.bind(fs.promises)
		let enteredResolver = () => {}
		let releaseResolver = () => {}
		const entered = new Promise<void>((resolve) => {
			enteredResolver = resolve
		})
		const blocked = new Promise<void>((resolve) => {
			releaseResolver = resolve
		})
		vi.spyOn(fs.promises, "mkdir").mockImplementation(
			async (directory, options) => {
				if (directory === target) {
					enteredResolver()
					await blocked
				}
				return realMkdir(directory, options)
			},
		)

		const directoryUpdate = runUpdate(
			{ uploadDir: target, framerate: 30 },
			"127.0.0.1",
		)
		await entered
		const interveningUpdate = await runUpdate({ framerate: 60 }, "127.0.0.1")
		expect(interveningUpdate.response.statusCode).toBe(200)
		releaseResolver()

		const completedDirectoryUpdate = await directoryUpdate
		expect(completedDirectoryUpdate.response.statusCode).toBe(200)
		expect(completedDirectoryUpdate.restartServer).toHaveBeenCalledOnce()
		expect(loadServerConfig().framerate).toBe(30)
		expect(loadServerConfig().uploadDir).toBe(target)
	})

	it("does not save a stale unchanged uploadDir from a queued tokenless request", async () => {
		const configModule = await import("@/utils/configHelper.ts")
		const originalLock = configModule.withServerConfigLock
		let releaseLock = () => {}
		let signalLockEntered = () => {}
		const blocked = new Promise<void>((resolve) => {
			releaseLock = resolve
		})
		const lockEntered = new Promise<void>((resolve) => {
			signalLockEntered = resolve
		})
		const blocker = originalLock(async () => {
			signalLockEntered()
			await blocked
		})
		await lockEntered

		let queuedUpdates = 0
		let signalFirstQueuedUpdate = () => {}
		let signalSecondQueuedUpdate = () => {}
		const firstQueuedUpdate = new Promise<void>((resolve) => {
			signalFirstQueuedUpdate = resolve
		})
		const secondQueuedUpdate = new Promise<void>((resolve) => {
			signalSecondQueuedUpdate = resolve
		})
		vi.spyOn(configModule, "withServerConfigLock").mockImplementation(
			(operation) => {
				queuedUpdates += 1
				if (queuedUpdates === 1) signalFirstQueuedUpdate()
				if (queuedUpdates === 2) signalSecondQueuedUpdate()
				return originalLock(operation)
			},
		)

		const target = path.join(tempDir, "authorized-share")
		const authorizedUpdate = runUpdate({ uploadDir: target }, "127.0.0.1")
		const tokenlessUpdate = (async () => {
			await firstQueuedUpdate
			return runUpdate(
				{ uploadDir: path.join(tempDir, "initial-share"), sensitivity: 0.4 },
				"127.0.0.1",
				{ origin: "http://localhost" },
			)
		})()

		try {
			await secondQueuedUpdate
		} finally {
			releaseLock()
		}

		const [authorizedResult, tokenlessResult] = await Promise.all([
			authorizedUpdate,
			tokenlessUpdate,
			blocker,
		])
		expect(authorizedResult.response.statusCode).toBe(200)
		expect(tokenlessResult.response.statusCode).toBe(200)
		expect(loadServerConfig().uploadDir).toBe(target)
		expect(tokenlessResult.updateRuntimeConfig).toHaveBeenCalledWith({
			sensitivity: 0.4,
		})
	})

	it("retains the current directory when a requested replacement is unusable", async () => {
		const currentDir = loadServerConfig().uploadDir
		const blockingFile = path.join(tempDir, "blocking-file")
		fs.writeFileSync(blockingFile, "not a directory")
		const { response, updateRuntimeConfig } = await runUpdate(
			{ uploadDir: path.join(blockingFile, "share"), sensitivity: 0.4 },
			"127.0.0.1",
		)

		expect(response.statusCode).toBe(400)
		expect(loadServerConfig().uploadDir).toBe(currentDir)
		expect(updateRuntimeConfig).not.toHaveBeenCalled()
	})

	it("rejects a directory the process cannot use", async () => {
		const target = path.join(tempDir, "inaccessible-share")
		fs.mkdirSync(target)
		vi.spyOn(fs.promises, "access").mockRejectedValueOnce(
			Object.assign(new Error("permission denied"), { code: "EACCES" }),
		)
		const currentDir = loadServerConfig().uploadDir
		const { response, updateRuntimeConfig } = await runUpdate(
			{ uploadDir: target, sensitivity: 0.4 },
			"127.0.0.1",
		)

		expect(response.statusCode).toBe(400)
		expect(loadServerConfig().uploadDir).toBe(currentDir)
		expect(updateRuntimeConfig).not.toHaveBeenCalled()
	})

	it("does not update runtime settings when persistence fails", async () => {
		const configModule = await import("@/utils/configHelper.ts")
		vi.spyOn(configModule, "saveServerConfig").mockImplementationOnce(() => {
			throw new Error("simulated persistence failure")
		})
		const { response, updateRuntimeConfig } = await runUpdate(
			{ framerate: 60, sensitivity: 0.4 },
			"127.0.0.1",
		)

		expect(response.statusCode).toBe(400)
		expect(updateRuntimeConfig).not.toHaveBeenCalled()
	})

	it("allows an empty uploadDir when no directory is configured and saves other settings", async () => {
		delete loadServerConfig().uploadDir
		const { response, updateRuntimeConfig, restartServer } = await runUpdate(
			{ uploadDir: "", sensitivity: 0.4 },
			"127.0.0.1",
		)

		expect(response.statusCode).toBe(200)
		expect(updateRuntimeConfig).toHaveBeenCalledWith({ sensitivity: 0.4 })
		expect(restartServer).not.toHaveBeenCalled()
		expect(loadServerConfig().uploadDir).toBeUndefined()
	})

	it("ignores unsupported stream quality without persisting or restarting", async () => {
		const configuredQuality = loadServerConfig().streamQuality
		const { response, restartServer } = await runUpdate(
			{ streamQuality: "ultra" },
			"127.0.0.1",
		)

		expect(response.statusCode).toBe(200)
		expect(loadServerConfig().streamQuality).toBe(configuredQuality)
		expect(restartServer).not.toHaveBeenCalled()
	})

	it.each([
		{ sensitivity: "high" },
		{ sensitivity: Number.NaN },
		{ invertScroll: "yes" },
		{ acceleration: null },
		{ screenWidth: 0 },
	])("rejects malformed runtime input settings: %o", async (settings) => {
		const { response, updateRuntimeConfig } = await runUpdate(
			settings,
			"127.0.0.1",
		)

		expect(response.statusCode).toBe(400)
		expect(updateRuntimeConfig).not.toHaveBeenCalled()
	})

	it("rejects a loopback origin whose port differs from Host without side effects", async () => {
		const { response, updateRuntimeConfig } = await runUpdate(
			{ sensitivity: 0.4 },
			"127.0.0.1",
			{
				origin: "http://localhost:3000",
				host: "localhost:3001",
			},
		)

		expect(response.statusCode).toBe(401)
		expect(updateRuntimeConfig).not.toHaveBeenCalled()
	})

	it.each([null, 42, "", "   ", "bad\0path"])(
		"rejects an invalid uploadDir value (%s) before updating runtime settings",
		async (uploadDir) => {
			const { response, updateRuntimeConfig } = await runUpdate(
				{ uploadDir },
				"127.0.0.1",
			)

			expect(response.statusCode).toBe(400)
			expect(updateRuntimeConfig).not.toHaveBeenCalled()
			expect(loadServerConfig().uploadDir).toBe(
				path.join(tempDir, "initial-share"),
			)
		},
	)

	it("allows same-origin local browser requests without a token for other settings", async () => {
		const { response, updateRuntimeConfig } = await runUpdate(
			{ sensitivity: 0.4 },
			"127.0.0.1",
			{ origin: "http://localhost" },
		)

		expect(response.statusCode).toBe(200)
		expect(updateRuntimeConfig).toHaveBeenCalledWith({ sensitivity: 0.4 })
	})

	it("rejects cross-origin local browser requests without a token", async () => {
		const { response, updateRuntimeConfig } = await runUpdate(
			{ sensitivity: 0.4 },
			"127.0.0.1",
			{ origin: "http://attacker.example", host: "attacker.example" },
		)

		expect(response.statusCode).toBe(401)
		expect(updateRuntimeConfig).not.toHaveBeenCalled()
	})

	it("accepts a matching HTTP loopback origin and authority", async () => {
		const target = path.join(tempDir, "http-share")
		const { response } = await runUpdate({ uploadDir: target }, "127.0.0.1", {
			token: "paired-token",
			origin: "http://localhost:3000",
			host: "localhost:3000",
		})

		expect(response.statusCode).toBe(200)
	})

	const invalidOrigins: Array<{
		label: string
		origin: string
		host?: string
		encrypted?: boolean
	}> = [
		{ label: "HTTPS origin on an HTTP socket", origin: "https://localhost" },
		{
			label: "HTTP origin on an HTTPS socket",
			origin: "http://localhost",
			encrypted: true,
		},
		{
			label: "mismatched port",
			origin: "http://localhost:3001",
			host: "localhost:3000",
		},
		{
			label: "non-loopback origin",
			origin: "http://attacker.example",
			host: "attacker.example",
		},
		{ label: "origin with a path", origin: "http://localhost/settings" },
		{
			label: "non-canonical origin with a trailing slash",
			origin: "http://localhost/",
		},
		{ label: "null origin", origin: "null" },
		{ label: "malformed origin", origin: "http://[::1" },
	]

	it.each(invalidOrigins)(
		"rejects $label",
		async ({ origin, host, encrypted }) => {
			const { response } = await runUpdate(
				{ uploadDir: path.join(tempDir, "rejected-share") },
				"127.0.0.1",
				{
					token: "paired-token",
					origin,
					host,
					encrypted,
				},
			)

			expect(response.statusCode).toBe(403)
			expect(loadServerConfig().uploadDir).toBe(
				path.join(tempDir, "initial-share"),
			)
		},
	)

	const invalidRequestOptions: Array<{
		label: string
		options: RequestOptions
	}> = [
		{ label: "missing Origin", options: { token: "paired-token" } },
		{
			label: "missing Host",
			options: {
				token: "paired-token",
				origin: "http://localhost",
				host: "",
			},
		},
		{
			label: "forwarded protocol header",
			options: {
				token: "paired-token",
				origin: "http://localhost",
				headers: { "x-forwarded-proto": "https" },
			},
		},
		{
			label: "Forwarded header",
			options: {
				token: "paired-token",
				origin: "http://localhost",
				headers: { forwarded: "for=192.0.2.1;proto=https" },
			},
		},
	]
	it.each(invalidRequestOptions)(
		"rejects $label for a directory change",
		async ({ options }) => {
			const { response } = await runUpdate(
				{ uploadDir: path.join(tempDir, "rejected-share") },
				"127.0.0.1",
				options,
			)

			expect(response.statusCode).toBe(403)
		},
	)

	it("requires a paired token even for a direct local directory change", async () => {
		const { response } = await runUpdate(
			{ uploadDir: path.join(tempDir, "no-token-share") },
			"127.0.0.1",
			{ origin: "http://localhost" },
		)

		expect(response.statusCode).toBe(401)
		expect(loadServerConfig().uploadDir).toBe(
			path.join(tempDir, "initial-share"),
		)
	})

	it("preserves 413 behavior for oversized config request bodies", async () => {
		const { response, updateRuntimeConfig } = await runUpdate(
			{ sensitivity: 0.4 },
			"127.0.0.1",
			{
				origin: "http://localhost",
				contentLength: 1024 * 1024 + 1,
			},
		)

		expect(response.statusCode).toBe(413)
		expect(updateRuntimeConfig).not.toHaveBeenCalled()
	})

	it("rejects loopback requests marked as forwarded by a proxy", async () => {
		const { response } = await runUpdate(
			{ uploadDir: path.join(tempDir, "proxied-share") },
			"127.0.0.1",
			{
				token: "paired-token",
				origin: "http://localhost",
				headers: { "x-forwarded-for": "192.168.1.50" },
			},
		)

		expect(response.statusCode).toBe(403)
		expect(loadServerConfig().uploadDir).toBe(
			path.join(tempDir, "initial-share"),
		)
	})

	it("rejects a cross-origin browser request to change the shared directory", async () => {
		const { response } = await runUpdate(
			{ uploadDir: path.join(tempDir, "cross-origin-share") },
			"127.0.0.1",
			{ token: "paired-token", origin: "http://attacker.example" },
		)

		expect(response.statusCode).toBe(403)
		expect(loadServerConfig().uploadDir).toBe(
			path.join(tempDir, "initial-share"),
		)
	})
})
