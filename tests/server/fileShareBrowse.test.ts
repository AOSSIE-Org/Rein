import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	BROWSE_STAT_CONCURRENCY,
	type DirectoryItem,
	handleFileBrowse,
	sortDirectoryItems,
} from "@/server/signalling/handlers/fileShare.ts"

let tempDir = ""

vi.mock("@/utils/configHelper.ts", () => ({
	getUploadDir: () => tempDir,
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

function loopbackRequest(url: string): IncomingMessage {
	const req = new Readable({ read() {} }) as unknown as IncomingMessage
	Object.assign(req, {
		url,
		headers: { host: "localhost" },
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req
}

class FakeResponse extends EventEmitter {
	statusCode = 0
	body = ""
	writeHead(status: number) {
		this.statusCode = status
		return this
	}
	end(chunk?: string | Buffer) {
		if (chunk) this.body += chunk.toString()
	}
	json(): Record<string, unknown> {
		return JSON.parse(this.body) as Record<string, unknown>
	}
}

describe("sortDirectoryItems", () => {
	const items: DirectoryItem[] = [
		{
			name: "alpha-folder",
			path: "/tmp/alpha-folder",
			isDir: true,
			size: 0,
			mimeType: "directory",
			modifiedAt: 2000,
		},
		{
			name: "photo.png",
			path: "/tmp/photo.png",
			isDir: false,
			size: 500,
			mimeType: "image/png",
			modifiedAt: 3000,
		},
		{
			name: "song.mp3",
			path: "/tmp/song.mp3",
			isDir: false,
			size: 100,
			mimeType: "audio/mpeg",
			modifiedAt: 1000,
		},
		{
			name: "zeta-folder",
			path: "/tmp/zeta-folder",
			isDir: true,
			size: 0,
			mimeType: "directory",
			modifiedAt: 4000,
		},
	]

	it("sorts by modifiedAt desc by default without directories-first bias", () => {
		const sorted = sortDirectoryItems(items)
		expect(sorted.map((i) => i.name)).toEqual([
			"zeta-folder",
			"photo.png",
			"alpha-folder",
			"song.mp3",
		])
	})

	it("sorts by modifiedAt asc without directories-first bias", () => {
		const sorted = sortDirectoryItems(items, "modifiedAt", "asc")
		expect(sorted.map((i) => i.name)).toEqual([
			"song.mp3",
			"alpha-folder",
			"photo.png",
			"zeta-folder",
		])
	})

	it("sorts by name asc and desc uniformly across files and directories", () => {
		expect(sortDirectoryItems(items, "name", "asc").map((i) => i.name)).toEqual(
			["alpha-folder", "photo.png", "song.mp3", "zeta-folder"],
		)
		expect(
			sortDirectoryItems(items, "name", "desc").map((i) => i.name),
		).toEqual(["zeta-folder", "song.mp3", "photo.png", "alpha-folder"])
	})

	it("sorts by size asc and desc uniformly", () => {
		expect(sortDirectoryItems(items, "size", "asc").map((i) => i.name)).toEqual(
			["alpha-folder", "zeta-folder", "song.mp3", "photo.png"],
		)
		expect(
			sortDirectoryItems(items, "size", "desc").map((i) => i.name),
		).toEqual(["photo.png", "song.mp3", "alpha-folder", "zeta-folder"])
	})

	it("sorts by type placing directories first and files by mimeType", () => {
		expect(sortDirectoryItems(items, "type", "asc").map((i) => i.name)).toEqual(
			["alpha-folder", "zeta-folder", "song.mp3", "photo.png"],
		)
		expect(
			sortDirectoryItems(items, "type", "desc").map((i) => i.name),
		).toEqual(["zeta-folder", "alpha-folder", "photo.png", "song.mp3"])
	})
})

describe("handleFileBrowse", () => {
	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-browse-test-"))
		fs.mkdirSync(path.join(tempDir, "docs"))
		fs.writeFileSync(path.join(tempDir, "b-image.png"), "123456")
		fs.writeFileSync(path.join(tempDir, "a-audio.mp3"), "12")
		fs.utimesSync(path.join(tempDir, "docs"), new Date(1000), new Date(1000))
		fs.utimesSync(
			path.join(tempDir, "b-image.png"),
			new Date(3000),
			new Date(3000),
		)
		fs.utimesSync(
			path.join(tempDir, "a-audio.mp3"),
			new Date(2000),
			new Date(2000),
		)
	})

	afterEach(() => {
		vi.restoreAllMocks()
		if (tempDir && fs.existsSync(tempDir)) {
			fs.rmSync(tempDir, { recursive: true, force: true })
		}
	})

	it("defaults to modifiedAt desc when query params are omitted or invalid", async () => {
		const res = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest("/api/files/browse?sortBy=invalid&sortOrder=bogus"),
			res as unknown as ServerResponse,
		)
		expect(res.statusCode).toBe(200)
		const payload = res.json() as { items: DirectoryItem[] }
		expect(payload.items.map((i) => i.name)).toEqual([
			"b-image.png",
			"a-audio.mp3",
			"docs",
		])
	})

	it("respects sortBy=type&sortOrder=asc", async () => {
		const res = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest("/api/files/browse?sortBy=type&sortOrder=asc"),
			res as unknown as ServerResponse,
		)
		expect(res.statusCode).toBe(200)
		const payload = res.json() as { items: DirectoryItem[] }
		expect(payload.items.map((i) => i.name)).toEqual([
			"docs",
			"a-audio.mp3",
			"b-image.png",
		])
	})

	it("respects sortBy=name&sortOrder=asc", async () => {
		const res = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest("/api/files/browse?sortBy=name&sortOrder=asc"),
			res as unknown as ServerResponse,
		)
		expect(res.statusCode).toBe(200)
		const payload = res.json() as { items: DirectoryItem[] }
		expect(payload.items.map((i) => i.name)).toEqual([
			"a-audio.mp3",
			"b-image.png",
			"docs",
		])
	})

	it("avoids synchronous existsSync and statSync calls while browsing", async () => {
		const existsSpy = vi.spyOn(fs, "existsSync")
		const statSyncSpy = vi.spyOn(fs, "statSync")

		const res = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest(`/api/files/browse?path=${encodeURIComponent(tempDir)}`),
			res as unknown as ServerResponse,
		)

		expect(res.statusCode).toBe(200)
		expect(existsSpy).not.toHaveBeenCalled()
		expect(statSyncSpy).not.toHaveBeenCalled()
		const payload = res.json() as { items: DirectoryItem[] }
		expect(payload.items).toHaveLength(3)
	})

	it("falls back to default dir for missing paths and resolves file paths to parent dir", async () => {
		const missingRes = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest(
				`/api/files/browse?path=${encodeURIComponent(path.join(tempDir, "does-not-exist"))}`,
			),
			missingRes as unknown as ServerResponse,
		)
		expect(missingRes.statusCode).toBe(200)
		expect(missingRes.json().currentPath).toBe(tempDir)

		const fileRes = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest(
				`/api/files/browse?path=${encodeURIComponent(path.join(tempDir, "b-image.png"))}`,
			),
			fileRes as unknown as ServerResponse,
		)
		expect(fileRes.statusCode).toBe(200)
		expect(fileRes.json().currentPath).toBe(tempDir)
	})

	it("skips hidden dotfiles and unreadable entries without failing the listing", async () => {
		fs.writeFileSync(path.join(tempDir, ".secret"), "hidden")
		const unreadablePath = path.join(tempDir, "unreadable.txt")
		fs.writeFileSync(unreadablePath, "bad")

		const origStat = fs.promises.stat.bind(fs.promises)
		vi.spyOn(fs.promises, "stat").mockImplementation(async (target, opts) => {
			if (String(target) === unreadablePath) {
				throw new Error("EACCES")
			}
			return origStat(target, opts)
		})

		const res = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest("/api/files/browse?sortBy=name&sortOrder=asc"),
			res as unknown as ServerResponse,
		)

		expect(res.statusCode).toBe(200)
		const payload = res.json() as { items: DirectoryItem[] }
		expect(payload.items.map((i) => i.name)).toEqual([
			"a-audio.mp3",
			"b-image.png",
			"docs",
		])
	})

	it("bounds concurrent fs.promises.stat calls when browsing large directories", async () => {
		const manyDir = path.join(tempDir, "many")
		fs.mkdirSync(manyDir)
		const totalFiles = BROWSE_STAT_CONCURRENCY + 10
		for (let i = 0; i < totalFiles; i++) {
			fs.writeFileSync(path.join(manyDir, `file-${i}.txt`), "x")
		}

		const origStat = fs.promises.stat.bind(fs.promises)
		let active = 0
		let peakActive = 0
		vi.spyOn(fs.promises, "stat").mockImplementation(async (target, opts) => {
			const p = String(target)
			if (p !== manyDir && p.startsWith(manyDir)) {
				active++
				peakActive = Math.max(peakActive, active)
				try {
					await new Promise((resolve) => setTimeout(resolve, 5))
					return await origStat(target, opts)
				} finally {
					active--
				}
			}
			return origStat(target, opts)
		})

		const res = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest(`/api/files/browse?path=${encodeURIComponent(manyDir)}`),
			res as unknown as ServerResponse,
		)

		expect(res.statusCode).toBe(200)
		const payload = res.json() as { items: DirectoryItem[] }
		expect(payload.items).toHaveLength(totalFiles)
		expect(peakActive).toBeGreaterThan(1)
		expect(peakActive).toBeLessThanOrEqual(BROWSE_STAT_CONCURRENCY)
	})

	it("recreates the default directory asynchronously if missing", async () => {
		fs.rmSync(tempDir, { recursive: true, force: true })
		const mkdirSpy = vi.spyOn(fs.promises, "mkdir")

		const res = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest("/api/files/browse"),
			res as unknown as ServerResponse,
		)

		expect(res.statusCode).toBe(200)
		expect(mkdirSpy).toHaveBeenCalledWith(tempDir, { recursive: true })
		expect(fs.existsSync(tempDir)).toBe(true)
	})
})
