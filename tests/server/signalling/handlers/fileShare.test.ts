import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	closeFileShareEventClients,
	type DirectoryItem,
	handleFileBrowse,
	handleFileDelete,
	handleFileDownload,
	handleFileEvents,
	handleFileList,
	handleFileUpload,
	sortDirectoryItems,
} from "@/server/signalling/handlers/fileShare.ts"

let tempDir = ""

vi.mock("@/utils/configHelper.ts", () => ({
	getUploadDir: () => tempDir || "/tmp/rein-test-uploads",
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

function makeMalformedRequest(): IncomingMessage {
	return Object.assign(new EventEmitter(), {
		url: "http://[",
		headers: { host: "[" },
		socket: { remoteAddress: "127.0.0.1" },
	}) as unknown as IncomingMessage
}

function loopbackRequest(
	url: string,
	extra: Partial<IncomingMessage> = {},
): IncomingMessage {
	const req = new Readable({ read() {} }) as unknown as IncomingMessage
	Object.assign(req, {
		url,
		headers: { host: "localhost" },
		socket: { remoteAddress: "127.0.0.1" },
		...extra,
	})
	return req
}

function multipartUpload(name: string): IncomingMessage {
	const boundary = "X-BOUNDARY"
	const body = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${boundary}--\r\n`,
	)
	const req = Readable.from([body]) as unknown as IncomingMessage
	Object.assign(req, {
		url: "/api/files/upload",
		headers: {
			host: "localhost",
			"content-type": `multipart/form-data; boundary=${boundary}`,
		},
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req
}

class FakeResponse extends EventEmitter {
	statusCode = 0
	writes: string[] = []
	ended = false
	/** Make writes of `data:` events throw, like a socket that has gone away. */
	failDataWrites = false

	get body(): string {
		return this.writes.join("")
	}

	writeHead(status: number): this {
		this.statusCode = status
		return this
	}

	write(chunk: string): boolean {
		if (this.failDataWrites && String(chunk).startsWith("data: ")) {
			throw new Error("socket closed")
		}
		this.writes.push(String(chunk))
		return true
	}

	end(chunk?: string | Buffer): this {
		this.ended = true
		if (chunk) this.writes.push(chunk.toString())
		this.emit("finish")
		return this
	}

	json(): Record<string, unknown> {
		return JSON.parse(this.body) as Record<string, unknown>
	}

	/** The JSON `data:` events written to the stream, in order. */
	events(): Array<Record<string, unknown>> {
		return this.writes
			.filter((w) => w.startsWith("data: "))
			.map((w) => JSON.parse(w.slice(6)))
	}
}

const asResponse = (r: FakeResponse) => r as unknown as ServerResponse

async function upload(name: string): Promise<string> {
	const res = new FakeResponse()
	await handleFileUpload(multipartUpload(name), asResponse(res), "phone")
	return JSON.parse(res.body).fileId
}

async function remove(fileId: string) {
	const res = new FakeResponse()
	await handleFileDelete(
		loopbackRequest(`/api/files?fileId=${fileId}`),
		asResponse(res),
	)
	return res
}

describe("file-share HTTP handlers", () => {
	it.each([
		["browse", handleFileBrowse],
		["download", handleFileDownload],
		["delete", handleFileDelete],
	])("returns 400 for malformed request URLs in %s", async (_name, handler) => {
		const response = new FakeResponse()

		await expect(
			Promise.resolve().then(() =>
				handler(makeMalformedRequest(), asResponse(response)),
			),
		).resolves.toBeUndefined()

		expect(response.statusCode).toBe(400)
		expect(response.json()).toEqual({
			error: "Invalid request URL",
		})
	})
})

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
		if (tempDir && fs.existsSync(tempDir)) {
			fs.rmSync(tempDir, { recursive: true, force: true })
		}
		tempDir = ""
	})

	it("defaults to modifiedAt desc when query params are omitted or invalid", async () => {
		const res = new FakeResponse()
		await handleFileBrowse(
			loopbackRequest("/api/files/browse?sortBy=invalid&sortOrder=bogus"),
			asResponse(res),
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
			asResponse(res),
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
			asResponse(res),
		)
		expect(res.statusCode).toBe(200)
		const payload = res.json() as { items: DirectoryItem[] }
		expect(payload.items.map((i) => i.name)).toEqual([
			"a-audio.mp3",
			"b-image.png",
			"docs",
		])
	})
})

describe("file share event stream", () => {
	const streams: FakeResponse[] = []

	function connect(): FakeResponse {
		const res = new FakeResponse()
		streams.push(res)
		handleFileEvents(loopbackRequest("/api/files/events"), asResponse(res))
		return res
	}

	beforeEach(() => {
		vi.useFakeTimers()
		vi.spyOn(fs.promises, "writeFile").mockResolvedValue(undefined)
		vi.spyOn(fs.promises, "mkdir").mockResolvedValue(undefined)
	})

	afterEach(async () => {
		// Closing a stream stops its keep-alive timer.
		for (const res of streams.splice(0)) res.emit("close")
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	it("sends the current files as one snapshot when a client connects", async () => {
		const a = await upload("a.txt")
		const b = await upload("b.txt")

		const res = connect()
		const events = res.events()

		expect(events).toHaveLength(1)
		expect(events[0].type).toBe("snapshot")
		const ids = (events[0].files as Array<{ fileId: string }>).map(
			(f) => f.fileId,
		)
		expect(ids).toEqual(expect.arrayContaining([a, b]))
		expect(events[0].files).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					fileId: a,
					name: "a.txt",
					uploadedBy: "phone",
				}),
			]),
		)
	})

	it("leaves a deleted file out of the snapshot a reconnecting client gets", async () => {
		const gone = await upload("gone.txt")
		const kept = await upload("kept.txt")

		// Client A is connected and then drops off (Wi-Fi loss, sleep).
		const before = connect()
		before.emit("close")

		// While A is away, the file is deleted. A never sees file-deleted.
		await remove(gone)

		// A reconnects.
		const events = connect().events()
		const ids = (events[0].files as Array<{ fileId: string }>).map(
			(f) => f.fileId,
		)
		expect(ids).toContain(kept)
		expect(ids).not.toContain(gone)
	})

	it("keeps sending later changes as separate events after the snapshot", async () => {
		const res = connect()
		const added = await upload("late.txt")
		await remove(added)

		const types = res.events().map((e) => e.type)
		expect(types).toEqual(["snapshot", "incoming-file", "file-deleted"])
		expect(res.events()[1].fileId).toBe(added)
	})

	it("ends the stream when the snapshot cannot be written, so the client reconnects", async () => {
		await upload("x.txt")
		const res = new FakeResponse()
		res.failDataWrites = true
		streams.push(res)

		handleFileEvents(loopbackRequest("/api/files/events"), asResponse(res))
		expect(res.ended).toBe(true)

		// It was not left subscribed: a later upload is not written to it.
		res.failDataWrites = false
		await upload("y.txt")
		expect(res.events()).toEqual([])
	})

	it("streams file from disk when downloaded by fileId", async () => {
		const fileId = await upload("stream-test.txt")
		vi.spyOn(fs, "statSync").mockReturnValue({
			isFile: () => true,
			size: 12,
		} as unknown as fs.Stats)
		const mockStream = Readable.from(["stream-bytes"])
		const createStreamSpy = vi
			.spyOn(fs, "createReadStream")
			.mockReturnValue(mockStream as unknown as fs.ReadStream)

		const res = new FakeResponse()
		const streamEnded = new Promise((resolve) => mockStream.on("end", resolve))

		handleFileDownload(
			loopbackRequest(`/api/files/download?fileId=${fileId}`),
			asResponse(res),
		)

		await streamEnded

		expect(res.statusCode).toBe(200)
		expect(createStreamSpy).toHaveBeenCalledWith(
			expect.stringContaining("stream-test.txt"),
		)
		expect(res.writes).toContain("stream-bytes")
	})

	it("destroys the readStream when response closes before stream finishes", async () => {
		const fileId = await upload("cancel-test.txt")
		vi.spyOn(fs, "statSync").mockReturnValue({
			isFile: () => true,
			size: 100,
		} as unknown as fs.Stats)
		const hangingStream = new Readable({
			read() {},
		})
		const destroySpy = vi.spyOn(hangingStream, "destroy")
		vi.spyOn(fs, "createReadStream").mockReturnValue(
			hangingStream as unknown as fs.ReadStream,
		)

		const res = new FakeResponse()
		handleFileDownload(
			loopbackRequest(`/api/files/download?fileId=${fileId}`),
			asResponse(res),
		)

		res.emit("close")

		expect(destroySpy).toHaveBeenCalled()
	})

	it("returns 404 when fileId does not exist on disk during download", async () => {
		const fileId = await upload("missing.txt")
		vi.spyOn(fs, "statSync").mockImplementation(() => {
			throw new Error("ENOENT")
		})

		const res = new FakeResponse()
		handleFileDownload(
			loopbackRequest(`/api/files/download?fileId=${fileId}`),
			asResponse(res),
		)

		expect(res.statusCode).toBe(404)
		expect(res.json()).toEqual({
			error: "File not found on disk",
		})
	})

	it("closes active event streams and clears keep-alive timers via closeFileShareEventClients", async () => {
		const res = connect()
		expect(vi.getTimerCount()).toBe(1)

		closeFileShareEventClients()
		expect(res.ended).toBe(true)
		expect(vi.getTimerCount()).toBe(0)

		const eventsBefore = res.events().length
		await upload("after-shutdown.txt")
		expect(res.events()).toHaveLength(eventsBefore)
	})
})

describe("file share disk lifecycle & sanitization", () => {
	afterEach(() => {
		vi.restoreAllMocks()
	})

	it("sanitizes Content-Type with control characters and cleans up failed upload dirs", async () => {
		const localTempDir = await fs.promises.mkdtemp(
			path.join(os.tmpdir(), "rein-fileshare-test-"),
		)
		tempDir = localTempDir
		try {
			const boundary = "X-CTRL"
			const body = Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ctrl.txt"\r\nContent-Type: text/plain\u0001\r\n\r\nhello\r\n--${boundary}--\r\n`,
			)
			const req = Readable.from([body]) as unknown as IncomingMessage
			Object.assign(req, {
				url: "/api/files/upload",
				headers: {
					host: "localhost",
					"content-type": `multipart/form-data; boundary=${boundary}`,
				},
				socket: { remoteAddress: "127.0.0.1" },
			})
			const uploadRes = new FakeResponse()
			await handleFileUpload(req, asResponse(uploadRes), "phone")
			expect(uploadRes.statusCode).toBe(200)
			const { fileId } = uploadRes.json() as { fileId: string }

			// Verify stored mimeType was sanitized
			const listRes = new FakeResponse()
			handleFileList(loopbackRequest("/api/files/list"), asResponse(listRes))
			const listed = (
				listRes.json().files as Array<{ id: string; mimeType: string }>
			).find((f) => f.id === fileId)
			expect(listed?.mimeType).toBe("application/octet-stream")

			// Clean up uploaded file and verify UUID directory is removed
			const delRes = await remove(fileId)
			expect(delRes.statusCode).toBe(200)
			expect(fs.existsSync(path.join(localTempDir, fileId))).toBe(false)

			// Failed writeFile (even after creating a partial file) cleans up file + UUID directory
			const writeSpy = vi
				.spyOn(fs.promises, "writeFile")
				.mockImplementationOnce(async (targetPath) => {
					await fs.promises.appendFile(String(targetPath), "partial")
					throw Object.assign(new Error("EFBIG"), { code: "EFBIG" })
				})
			const failRes = new FakeResponse()
			await handleFileUpload(
				multipartUpload("fail.txt"),
				asResponse(failRes),
				"phone",
			)
			writeSpy.mockRestore()
			expect(failRes.statusCode).toBe(400)
			expect(failRes.json()).toEqual(
				expect.objectContaining({
					ok: false,
					error: expect.stringContaining("EFBIG"),
				}),
			)
			const remaining = await fs.promises.readdir(localTempDir)
			expect(remaining).toEqual([])
		} finally {
			tempDir = ""
			await fs.promises.rm(localTempDir, { recursive: true, force: true })
		}
	})

	it("cleans up UUID directory after ENOENT and retains record on unlink failure", async () => {
		const localTempDir = await fs.promises.mkdtemp(
			path.join(os.tmpdir(), "rein-fileshare-del-"),
		)
		tempDir = localTempDir
		try {
			// ENOENT on already-removed file still prunes the empty UUID directory
			const id1 = await upload("already-gone.txt")
			const uuidDir1 = path.join(localTempDir, id1)
			await fs.promises.unlink(path.join(uuidDir1, "already-gone.txt"))
			const res1 = await remove(id1)
			expect(res1.statusCode).toBe(200)
			expect(fs.existsSync(uuidDir1)).toBe(false)

			// Non-ENOENT unlink error retains metadata and returns 500
			const id2 = await upload("locked.txt")
			const unlinkSpy = vi
				.spyOn(fs.promises, "unlink")
				.mockRejectedValueOnce(
					Object.assign(new Error("EACCES"), { code: "EACCES" }),
				)
			const res2 = await remove(id2)
			unlinkSpy.mockRestore()
			expect(res2.statusCode).toBe(500)
			const listRes = new FakeResponse()
			handleFileList(loopbackRequest("/api/files/list"), asResponse(listRes))
			expect(
				(listRes.json().files as Array<{ id: string }>).some(
					(f) => f.id === id2,
				),
			).toBe(true)

			// Clean up id2
			await remove(id2)
		} finally {
			tempDir = ""
			await fs.promises.rm(localTempDir, { recursive: true, force: true })
		}
	})
})

describe("upload without a file", () => {
	it("returns 400 for a plain text field", async () => {
		const req = Object.assign(
			Readable.from([
				Buffer.from(
					'--X\r\nContent-Disposition: form-data; name="note"\r\n\r\nhello\r\n--X--\r\n',
				),
			]),
			{
				url: "/api/files/upload",
				headers: {
					host: "localhost",
					"content-type": "multipart/form-data; boundary=X",
				},
				socket: { remoteAddress: "127.0.0.1" },
			},
		) as unknown as IncomingMessage
		const res = new FakeResponse()

		await handleFileUpload(req, asResponse(res), "phone")

		expect(res.statusCode).toBe(400)
	})
})
