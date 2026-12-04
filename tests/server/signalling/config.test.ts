import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	handleGetConfig,
	handlePostConfig,
} from "@/server/signalling/handlers/config.ts"
import type { WebRTCManager } from "@/server/signalling/webRTC.ts"
import { loadServerConfig, saveServerConfig } from "@/utils/configHelper.ts"

function createMockReq(opts: {
	method: string
	body?: string
	remoteAddress?: string
}): IncomingMessage {
	const req = new EventEmitter() as EventEmitter & {
		method: string
		url: string
		headers: Record<string, string>
		socket: { remoteAddress: string }
		destroy: () => void
	}
	req.method = opts.method
	req.url = "/api/config"
	req.headers = { "content-type": "application/json" }
	req.socket = { remoteAddress: opts.remoteAddress ?? "127.0.0.1" }
	req.destroy = vi.fn()

	if (opts.body !== undefined) {
		queueMicrotask(() => {
			req.emit("data", Buffer.from(opts.body as string, "utf-8"))
			req.emit("end")
		})
	} else {
		queueMicrotask(() => {
			req.emit("end")
		})
	}

	return req as unknown as IncomingMessage
}

function createMockRes() {
	let resolveEnd: () => void
	const done = new Promise<void>((resolve) => {
		resolveEnd = resolve
	})
	const res = {
		status: 0,
		body: "",
		writeHead(status: number) {
			res.status = status
		},
		end(chunk?: string) {
			res.body = chunk ?? ""
			resolveEnd()
		},
		done,
		json() {
			return JSON.parse(res.body) as Record<string, unknown>
		},
	}
	return res
}

describe("POST / GET /api/config uploadDir validation", () => {
	let dataDir: string
	let tempRoot: string
	const origDataDir = process.env.REIN_DATA_DIR

	beforeEach(() => {
		dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-cfg-api-data-"))
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rein-cfg-api-uploads-"))
		process.env.REIN_DATA_DIR = dataDir
	})

	afterEach(() => {
		vi.restoreAllMocks()
		if (origDataDir === undefined) {
			delete process.env.REIN_DATA_DIR
		} else {
			process.env.REIN_DATA_DIR = origDataDir
		}
		fs.rmSync(dataDir, { recursive: true, force: true })
		fs.rmSync(tempRoot, { recursive: true, force: true })
	})

	function makeDeps() {
		const updateConfig = vi.fn()
		const restartServer = vi.fn(async () => {})
		const manager = { updateConfig } as unknown as WebRTCManager
		return {
			deps: {
				getWebrtcManager: () => manager,
				restartServer,
			},
			updateConfig,
			restartServer,
		}
	}

	it("persists a valid writable uploadDir and returns it from GET /api/config", async () => {
		const validDir = path.join(tempRoot, "my-shared")
		fs.mkdirSync(validDir)

		const { deps, updateConfig } = makeDeps()
		const res = createMockRes()
		handlePostConfig(
			createMockReq({
				method: "POST",
				body: JSON.stringify({ uploadDir: validDir }),
			}),
			res as unknown as ServerResponse,
			deps,
		)
		await res.done

		expect(res.status).toBe(200)
		expect(res.json()).toEqual({ ok: true })
		expect(updateConfig).toHaveBeenCalledTimes(1)

		const getRes = createMockRes()
		handleGetConfig(
			createMockReq({ method: "GET" }),
			getRes as unknown as ServerResponse,
		)
		await getRes.done
		expect(getRes.status).toBe(200)
		expect(
			(getRes.json().config as { uploadDir: string | null }).uploadDir,
		).toBe(path.resolve(validDir))
	})

	it("rejects filesystem root with 400 and preserves previous uploadDir", async () => {
		const prevDir = path.join(tempRoot, "previous")
		fs.mkdirSync(prevDir)
		saveServerConfig({ uploadDir: prevDir })

		const { deps, updateConfig } = makeDeps()
		const res = createMockRes()
		handlePostConfig(
			createMockReq({
				method: "POST",
				body: JSON.stringify({
					uploadDir: path.parse(tempRoot).root,
					sensitivity: 2,
				}),
			}),
			res as unknown as ServerResponse,
			deps,
		)
		await res.done

		expect(res.status).toBe(400)
		expect(res.json().ok).toBe(false)
		expect(String(res.json().error).toLowerCase()).toContain("root")
		expect(updateConfig).not.toHaveBeenCalled()
		expect(loadServerConfig().uploadDir).toBe(prevDir)
	})

	it("rejects the home directory itself with 400 and preserves previous uploadDir", async () => {
		const prevDir = path.join(tempRoot, "previous")
		fs.mkdirSync(prevDir)
		saveServerConfig({ uploadDir: prevDir })

		const { deps } = makeDeps()
		const res = createMockRes()
		handlePostConfig(
			createMockReq({
				method: "POST",
				body: JSON.stringify({ uploadDir: os.homedir() }),
			}),
			res as unknown as ServerResponse,
			deps,
		)
		await res.done

		expect(res.status).toBe(400)
		expect(res.json().ok).toBe(false)
		expect(String(res.json().error).toLowerCase()).toContain("home")
		expect(loadServerConfig().uploadDir).toBe(prevDir)
	})

	it("rejects a non-directory path with 400", async () => {
		const filePath = path.join(tempRoot, "file.txt")
		fs.writeFileSync(filePath, "data", "utf-8")

		const { deps } = makeDeps()
		const res = createMockRes()
		handlePostConfig(
			createMockReq({
				method: "POST",
				body: JSON.stringify({ uploadDir: filePath }),
			}),
			res as unknown as ServerResponse,
			deps,
		)
		await res.done

		expect(res.status).toBe(400)
		expect(res.json().ok).toBe(false)
		expect(loadServerConfig().uploadDir).toBeUndefined()
	})

	it("rejects an unwritable directory with 400 and preserves previous value", async () => {
		const prevDir = path.join(tempRoot, "previous")
		const badDir = path.join(tempRoot, "unwritable")
		fs.mkdirSync(prevDir)
		fs.mkdirSync(badDir)
		saveServerConfig({ uploadDir: prevDir })

		const origAccess = fs.accessSync
		vi.spyOn(fs, "accessSync").mockImplementation((target, mode) => {
			if (
				path.resolve(String(target)) === path.resolve(fs.realpathSync(badDir))
			) {
				throw Object.assign(new Error("EACCES"), { code: "EACCES" })
			}
			return origAccess(target, mode)
		})

		const { deps } = makeDeps()
		const res = createMockRes()
		handlePostConfig(
			createMockReq({
				method: "POST",
				body: JSON.stringify({ uploadDir: badDir }),
			}),
			res as unknown as ServerResponse,
			deps,
		)
		await res.done

		expect(res.status).toBe(400)
		expect(res.json().ok).toBe(false)
		expect(String(res.json().error).toLowerCase()).toContain("writable")
		expect(loadServerConfig().uploadDir).toBe(prevDir)
	})

	it("rejects NUL bytes and non-string uploadDir values with 400", async () => {
		const { deps } = makeDeps()

		const nulRes = createMockRes()
		handlePostConfig(
			createMockReq({
				method: "POST",
				body: JSON.stringify({ uploadDir: path.join(tempRoot, "a\0b") }),
			}),
			nulRes as unknown as ServerResponse,
			deps,
		)
		await nulRes.done
		expect(nulRes.status).toBe(400)
		expect(nulRes.json().ok).toBe(false)

		const numRes = createMockRes()
		handlePostConfig(
			createMockReq({
				method: "POST",
				body: JSON.stringify({ uploadDir: 12345 }),
			}),
			numRes as unknown as ServerResponse,
			deps,
		)
		await numRes.done
		expect(numRes.status).toBe(400)
		expect(numRes.json().ok).toBe(false)
	})

	it("clears a configured uploadDir when empty string or null is sent", async () => {
		const prevDir = path.join(tempRoot, "custom")
		fs.mkdirSync(prevDir)
		saveServerConfig({ uploadDir: prevDir })

		const { deps } = makeDeps()

		// Clear via empty string (as sent by Settings UI when input is cleared)
		const emptyRes = createMockRes()
		handlePostConfig(
			createMockReq({
				method: "POST",
				body: JSON.stringify({ uploadDir: "" }),
			}),
			emptyRes as unknown as ServerResponse,
			deps,
		)
		await emptyRes.done
		expect(emptyRes.status).toBe(200)
		expect(loadServerConfig().uploadDir).toBeUndefined()

		// Set again then clear via null
		saveServerConfig({ uploadDir: prevDir })
		const nullRes = createMockRes()
		handlePostConfig(
			createMockReq({
				method: "POST",
				body: JSON.stringify({ uploadDir: null }),
			}),
			nullRes as unknown as ServerResponse,
			deps,
		)
		await nullRes.done
		expect(nullRes.status).toBe(200)
		expect(loadServerConfig().uploadDir).toBeUndefined()
	})

	it("applies live input updates to the latest WebRTC manager resolved after body parsing", async () => {
		const staleUpdate = vi.fn()
		const freshUpdate = vi.fn()
		let activeManager = {
			updateConfig: staleUpdate,
		} as unknown as WebRTCManager

		const req = new EventEmitter() as EventEmitter & {
			method: string
			url: string
			headers: Record<string, string>
			socket: { remoteAddress: string }
			destroy: () => void
		}
		req.method = "POST"
		req.url = "/api/config"
		req.headers = { "content-type": "application/json" }
		req.socket = { remoteAddress: "127.0.0.1" }
		req.destroy = vi.fn()

		const res = createMockRes()
		handlePostConfig(
			req as unknown as IncomingMessage,
			res as unknown as ServerResponse,
			{
				getWebrtcManager: () => activeManager,
				restartServer: vi.fn(async () => {}),
			},
		)

		// Swap active manager while request body is still arriving
		activeManager = { updateConfig: freshUpdate } as unknown as WebRTCManager
		req.emit("data", Buffer.from(JSON.stringify({ sensitivity: 1.5 }), "utf-8"))
		req.emit("end")
		await res.done

		expect(res.status).toBe(200)
		expect(staleUpdate).not.toHaveBeenCalled()
		expect(freshUpdate).toHaveBeenCalledWith({ sensitivity: 1.5 })
	})
})
