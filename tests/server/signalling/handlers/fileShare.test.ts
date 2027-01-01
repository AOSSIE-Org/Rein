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

function remove(fileId: string) {
	const res = new FakeResponse()
	handleFileDelete(
		loopbackRequest(`/api/files?fileId=${fileId}`),
		asResponse(res),
	)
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
		// Uploads stream to disk, so give them a real folder.
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-events-test-"))
	})

	afterEach(async () => {
		// Closing a stream stops its keep-alive timer.
		for (const res of streams.splice(0)) res.emit("close")
		vi.useRealTimers()
		vi.restoreAllMocks()
		fs.rmSync(tempDir, { recursive: true, force: true })
		tempDir = ""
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
		remove(gone)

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
		remove(added)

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

describe("handleFileUpload streams the file to disk (#681)", () => {
	const BOUNDARY = "----ReinBoundary681"
	const MAX_FILE_BYTES = 512 * 1024 * 1024
	const partTail = Buffer.from(`\r\n--${BOUNDARY}--\r\n`)

	function partHead(name: string): Buffer {
		return Buffer.from(
			`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
		)
	}

	function uploadRequest(
		body: Readable,
		headers: Record<string, string> = {},
	): IncomingMessage {
		Object.assign(body, {
			url: "/api/files/upload",
			headers: {
				host: "localhost",
				"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				...headers,
			},
			socket: { remoteAddress: "127.0.0.1" },
		})
		return body as unknown as IncomingMessage
	}

	function splitEvery(buf: Buffer, size: number): Buffer[] {
		const parts: Buffer[] = []
		for (let i = 0; i < buf.length; i += size) {
			parts.push(buf.subarray(i, i + size))
		}
		return parts
	}

	async function send(req: IncomingMessage): Promise<FakeResponse> {
		const res = new FakeResponse()
		await handleFileUpload(req, asResponse(res), "phone")
		return res
	}

	async function waitFor(check: () => boolean, timeoutMs = 1000) {
		const deadline = Date.now() + timeoutMs
		while (!check()) {
			if (Date.now() > deadline) return false
			await new Promise((resolve) => setTimeout(resolve, 5))
		}
		return true
	}

	const staging = /^\.rein-[\da-f-]{36}\.partial$/
	const partialFiles = () =>
		fs.readdirSync(tempDir).filter((name) => staging.test(name))
	const hasPartialFile = () => partialFiles().length > 0

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-test-"))
	})

	afterEach(() => {
		vi.restoreAllMocks()
		fs.rmSync(tempDir, { recursive: true, force: true })
		tempDir = ""
	})

	// Every byte value, plus near-misses of the closing delimiter inside the file.
	const tricky = Buffer.concat([
		Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
		Buffer.from(`\r\n--${BOUNDARY.slice(0, -1)}`),
		Buffer.from(`--${BOUNDARY}`),
		Buffer.from(`\r\n--${BOUNDARY}X\r\n--${BOUNDARY}-X\r\n--${BOUNDARY}\rX`),
		Buffer.from(`\r\n--${BOUNDARY}--X\r\n--${BOUNDARY} \tX`),
		Buffer.from("\r\n\r"),
	])

	it.each([1, 7, 65536])(
		"saves the exact bytes when the body arrives in %i-byte chunks",
		async (size) => {
			const body = Buffer.concat([partHead("data.bin"), tricky, partTail])
			const res = await send(
				uploadRequest(Readable.from(splitEvery(body, size))),
			)

			expect(res.statusCode).toBe(200)
			const saved = res.json().path as string
			expect(path.basename(saved)).toBe("data.bin")
			expect(fs.readFileSync(saved).equals(tricky)).toBe(true)
		},
	)

	it.each(["", " \t"])(
		"stops at a following part with padding %j and split CRLF",
		async (padding) => {
			const body = Readable.from([
				partHead("first.bin"),
				Buffer.from(`first\r\n--${BOUNDARY}${padding}`),
				Buffer.from("\r"),
				Buffer.from(
					'\nContent-Disposition: form-data; name="other"\r\n\r\nsecond',
				),
				partTail,
			])
			const res = await send(uploadRequest(body))
			expect(res.statusCode).toBe(200)
			expect(fs.readFileSync(res.json().path as string, "utf8")).toBe("first")
		},
	)

	it("keeps fragmented padding linear and writes a false candidate intact", async () => {
		const pad = " \t".repeat(2048)
		const data = Buffer.from(`a\r\n--${BOUNDARY}${pad}X`)
		const end = Buffer.from(`\r\n--${BOUNDARY}--${pad}\r\n`)
		const chunks = [
			partHead("pad.bin"),
			...splitEvery(data, 1),
			...splitEvery(end, 1),
		]
		const concat = Buffer.concat
		let copied = 0
		const spy = vi
			.spyOn(Buffer, "concat")
			.mockImplementation((list, length) => {
				const result = concat(list, length)
				copied += result.length
				spy.mockClear()
				return result
			})
		const res = await send(uploadRequest(Readable.from(chunks)))
		spy.mockRestore()
		expect(res.statusCode).toBe(200)
		expect(fs.readFileSync(res.json().path as string).equals(data)).toBe(true)
		expect(copied).toBeLessThan(32 * (data.length + end.length))
	})

	it("accepts a padded closing boundary at EOF", async () => {
		const body = Readable.from([
			partHead("eof.bin"),
			Buffer.from(`x\r\n--${BOUNDARY}-- \t`),
		])
		const res = await send(uploadRequest(body))
		expect(res.statusCode).toBe(200)
		expect(fs.readFileSync(res.json().path as string, "utf8")).toBe("x")
	})

	it("allows a configured root named like a staging file", async () => {
		const name = ".rein-11111111-1111-4111-8111-111111111111.partial"
		const parent = tempDir
		tempDir = path.join(parent, name)
		fs.mkdirSync(tempDir)
		try {
			const res = await send(
				uploadRequest(
					Readable.from([partHead("done.bin"), Buffer.from("ok"), partTail]),
				),
			)
			expect(res.statusCode).toBe(200)
			const query = `?path=${encodeURIComponent(res.json().path as string)}`
			const browse = new FakeResponse()
			await handleFileBrowse(
				loopbackRequest(`/api/files/browse${query}`),
				asResponse(browse),
			)
			expect(browse.statusCode).toBe(200)
			const download = new FakeResponse()
			const finished = new Promise<void>((resolve) =>
				download.once("finish", resolve),
			)
			handleFileDownload(
				loopbackRequest(`/api/files/download${query}`),
				asResponse(download),
			)
			expect(download.statusCode).toBe(200)
			await finished
			expect(download.body).toBe("ok")
		} finally {
			tempDir = parent
		}
	})

	it("rejects a file name reserved for unfinished uploads", async () => {
		const name = ".rein-11111111-1111-4111-8111-111111111111.partial"
		const res = await send(
			uploadRequest(
				Readable.from([partHead(name), Buffer.from("x"), partTail]),
			),
		)
		expect(res.statusCode).toBe(400)
		expect(res.json()).toEqual({ ok: false, error: "Invalid file name" })
		expect(fs.readdirSync(tempDir)).toEqual([])
	})

	it("creates a missing upload folder when an upload starts", async () => {
		const parent = tempDir
		tempDir = path.join(parent, "missing", "uploads")
		try {
			const res = await send(
				uploadRequest(
					Readable.from([partHead("new.bin"), Buffer.from("ok"), partTail]),
				),
			)
			expect(res.statusCode).toBe(200)
			expect(fs.readFileSync(res.json().path as string, "utf8")).toBe("ok")
		} finally {
			tempDir = parent
		}
	})

	it("keeps reading explicit paths when the upload folder is unavailable", async () => {
		const parent = tempDir
		const shared = path.join(parent, "elsewhere")
		fs.mkdirSync(shared)
		const file = path.join(shared, "readme.txt")
		fs.writeFileSync(file, "hi")
		tempDir = path.join(parent, "missing")
		try {
			const browse = new FakeResponse()
			await handleFileBrowse(
				loopbackRequest(`/api/files/browse?path=${encodeURIComponent(shared)}`),
				asResponse(browse),
			)
			expect(browse.statusCode).toBe(200)
			expect(
				(browse.json().items as DirectoryItem[]).map((i) => i.name),
			).toEqual(["readme.txt"])
			const download = new FakeResponse()
			const finished = new Promise<void>((resolve) =>
				download.once("finish", resolve),
			)
			handleFileDownload(
				loopbackRequest(`/api/files/download?path=${encodeURIComponent(file)}`),
				asResponse(download),
			)
			expect(download.statusCode).toBe(200)
			await finished
			expect(download.body).toBe("hi")
			// Reads never create the upload folder; only an upload does.
			expect(fs.existsSync(tempDir)).toBe(false)
		} finally {
			tempDir = parent
		}
	})

	it("pauses consumption until the first file write drains", async () => {
		const create = fs.createWriteStream
		let writer: fs.WriteStream | undefined
		vi.spyOn(fs, "createWriteStream").mockImplementationOnce((file) => {
			writer = create(file, { highWaterMark: 1 })
			writer.cork()
			return writer
		})
		const input = new Readable({ read() {} })
		const done = send(uploadRequest(input))
		const data = Buffer.alloc(1024, 0x61)
		input.push(Buffer.concat([partHead("slow.bin"), data]))
		let res: FakeResponse
		try {
			expect(
				await waitFor(() => writer?.writableNeedDrain === true, 3000),
			).toBe(true)
			input.push(partTail)
			await new Promise<void>((resolve) => setImmediate(resolve))
			expect(input.isPaused()).toBe(true)
			expect(input.readableLength).toBe(partTail.length)
		} finally {
			writer?.uncork()
			input.push(null)
			res = await done
		}
		expect(res.statusCode).toBe(200)
		expect(fs.readFileSync(res.json().path as string)).toEqual(data)
	})

	it("rejects a truncated delimiter and removes the unfinished file", async () => {
		const body = Readable.from([
			partHead("unfinished.bin"),
			Buffer.from(`unfinished\r\n--${BOUNDARY}-`),
		])
		expect((await send(uploadRequest(body))).statusCode).toBe(400)
		expect(fs.readdirSync(tempDir)).toEqual([])
	})

	it("keeps pending files out of browse and download until the upload closes", async () => {
		const stream = new Readable({ read() {} })
		const done = send(uploadRequest(stream))
		let res: FakeResponse
		stream.push(partHead("pending.bin"))
		stream.push(Buffer.alloc(1024, 1))
		try {
			expect(await waitFor(hasPartialFile, 3000)).toBe(true)
			expect(fs.readdirSync(tempDir)).toEqual(partialFiles())
			const file = path.join(tempDir, partialFiles()[0])
			const listing = new FakeResponse()
			await handleFileBrowse(
				loopbackRequest("/api/files/browse"),
				asResponse(listing),
			)
			expect(listing.json().items).toEqual([])
			const direct = new FakeResponse()
			await handleFileBrowse(
				loopbackRequest(`/api/files/browse?path=${encodeURIComponent(file)}`),
				asResponse(direct),
			)
			expect(direct.json().items).toEqual([])
			const download = new FakeResponse()
			handleFileDownload(
				loopbackRequest(`/api/files/download?path=${encodeURIComponent(file)}`),
				asResponse(download),
			)
			expect(download.statusCode).toBe(404)
		} finally {
			stream.push(partTail)
			stream.push(null)
			res = await done
		}
		expect(res.statusCode).toBe(200)
		expect(fs.readdirSync(tempDir)).toEqual([res.json().fileId])
		expect(fs.statSync(res.json().path as string).size).toBe(1024)
	})

	it("refuses a link that points at an unfinished upload", async () => {
		const partial = path.join(
			tempDir,
			".rein-22222222-2222-4222-8222-222222222222.partial",
		)
		fs.writeFileSync(partial, "partial")
		const link = path.join(tempDir, "innocent.bin")
		// Windows may require privileges to create file symlinks.
		if (process.platform === "win32") {
			fs.writeFileSync(link, "")
			const native = fs.realpathSync.native
			vi.spyOn(fs.realpathSync, "native").mockImplementation((file) =>
				native(file === link ? partial : file),
			)
		} else {
			fs.symlinkSync(partial, link)
		}
		const res = new FakeResponse()
		handleFileDownload(
			loopbackRequest(`/api/files/download?path=${encodeURIComponent(link)}`),
			asResponse(res),
		)
		expect(res.statusCode).toBe(404)
	})

	// Windows may require privileges to create file symlinks.
	it.skipIf(process.platform === "win32")(
		"leaves a link to an unfinished upload out of browse",
		async () => {
			const partial = path.join(
				tempDir,
				".rein-44444444-4444-4444-8444-444444444444.partial",
			)
			fs.writeFileSync(partial, "partial")
			const link = path.join(tempDir, "alias.bin")
			fs.symlinkSync(partial, link)
			const res = new FakeResponse()
			await handleFileBrowse(
				loopbackRequest(
					`/api/files/browse?path=${encodeURIComponent(tempDir)}`,
				),
				asResponse(res),
			)
			expect(res.statusCode).toBe(200)
			expect(res.json().items).toEqual([])
		},
	)

	// Windows may require privileges to create symlinks.
	it.skipIf(process.platform === "win32")(
		"keeps a link to a folder named like a staging file in browse",
		async () => {
			const dir = path.join(
				tempDir,
				".rein-55555555-5555-4555-8555-555555555555.partial",
			)
			fs.mkdirSync(dir)
			fs.symlinkSync(dir, path.join(tempDir, "alias-dir"), "dir")
			const res = new FakeResponse()
			await handleFileBrowse(
				loopbackRequest(
					`/api/files/browse?path=${encodeURIComponent(tempDir)}`,
				),
				asResponse(res),
			)
			expect(res.statusCode).toBe(200)
			const payload = res.json() as { items: DirectoryItem[] }
			expect(payload.items.map((item) => item.name)).toEqual(["alias-dir"])
		},
	)

	it("never removes a staging file it did not create", async () => {
		// Simulate a staging name that already exists, so the exclusive open fails.
		let other = ""
		const create = fs.createWriteStream
		vi.spyOn(fs, "createWriteStream").mockImplementationOnce((file, opts) => {
			other = String(file)
			fs.writeFileSync(other, "another upload")
			return create(file, opts)
		})
		const res = await send(
			uploadRequest(
				Readable.from([partHead("clash.bin"), Buffer.from("x"), partTail]),
			),
		)
		expect(res.statusCode).toBe(400)
		expect(fs.readFileSync(other, "utf8")).toBe("another upload")
	})

	it("keeps an orphaned partial upload private in any folder after a restart", async () => {
		// Left in a folder Rein no longer uses, e.g. the fallback after the
		// configured folder becomes usable again. No in-memory state remains.
		const oldRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rein-old-root-"))
		try {
			const file = path.join(
				oldRoot,
				".rein-22222222-2222-4222-8222-222222222222.partial",
			)
			fs.writeFileSync(file, "partial")
			const download = new FakeResponse()
			handleFileDownload(
				loopbackRequest(`/api/files/download?path=${encodeURIComponent(file)}`),
				asResponse(download),
			)
			expect(download.statusCode).toBe(404)
			for (const target of [oldRoot, file]) {
				const browse = new FakeResponse()
				await handleFileBrowse(
					loopbackRequest(
						`/api/files/browse?path=${encodeURIComponent(target)}`,
					),
					asResponse(browse),
				)
				expect(browse.statusCode).toBe(200)
				expect(browse.json().items).toEqual([])
			}
		} finally {
			fs.rmSync(oldRoot, { recursive: true, force: true })
		}
	})

	it("leaves another upload's unfinished file alone", async () => {
		const other = path.join(
			tempDir,
			".rein-33333333-3333-4333-8333-333333333333.partial",
		)
		fs.writeFileSync(other, "someone else's bytes")
		const ok = await send(
			uploadRequest(
				Readable.from([partHead("mine.bin"), Buffer.from("x"), partTail]),
			),
		)
		expect(ok.statusCode).toBe(200)
		const bad = await send(
			uploadRequest(
				Readable.from([
					partHead("bad.bin"),
					Buffer.from(`x\r\n--${BOUNDARY}-`),
				]),
			),
		)
		expect(bad.statusCode).toBe(400)
		expect(fs.readFileSync(other, "utf8")).toBe("someone else's bytes")
	})

	it("cleans up if publishing the completed file fails", async () => {
		vi.spyOn(fs.promises, "rename").mockRejectedValueOnce(
			new Error("rename failed"),
		)
		const body = Readable.from([
			partHead("failed.bin"),
			Buffer.from("x"),
			partTail,
		])
		expect((await send(uploadRequest(body))).statusCode).toBe(400)
		expect(fs.readdirSync(tempDir)).toEqual([])
	})

	it("never joins the whole upload into one buffer or string", async () => {
		const chunkSize = 64 * 1024
		const content = Buffer.alloc(4 * 1024 * 1024, 0x61)
		const body = Buffer.concat([partHead("big.bin"), content, partTail])
		const chunks = splitEvery(body, chunkSize)
		const concatSpy = vi.spyOn(Buffer, "concat")
		const toStringSpy = vi.spyOn(Buffer.prototype, "toString")

		const res = await send(uploadRequest(Readable.from(chunks)))

		const sizes = [
			...concatSpy.mock.results.map((r) => (r.value as Buffer).length),
			...toStringSpy.mock.contexts.map((b) => (b as Buffer).length),
		]
		vi.restoreAllMocks()
		expect(res.statusCode).toBe(200)
		expect(fs.statSync(res.json().path as string).size).toBe(content.length)
		expect(Math.max(0, ...sizes)).toBeLessThan(2 * chunkSize)
	})

	it("answers 413 past the limit, drains the request and removes the partial file", async () => {
		let sawPartialFile = false
		let drained = false
		async function* body() {
			yield Buffer.concat([partHead("too-big.bin"), Buffer.from("partial")])
			sawPartialFile = await waitFor(hasPartialFile, 500)
			// Zero-filled, so its pages are never touched unless something reads it.
			yield Buffer.alloc(MAX_FILE_BYTES)
			yield Buffer.from("rest of the body")
			drained = true
		}

		const res = await send(uploadRequest(Readable.from(body())))

		expect(res.statusCode).toBe(413)
		expect(sawPartialFile).toBe(true)
		expect(await waitFor(() => drained)).toBe(true)
		expect(fs.readdirSync(tempDir)).toEqual([])
	})

	it("removes the partial file when the client aborts mid-upload", async () => {
		const stream = new Readable({ read() {} })
		const res = new FakeResponse()
		const done = handleFileUpload(
			uploadRequest(stream),
			asResponse(res),
			"phone",
		)
		stream.push(Buffer.concat([partHead("abort.bin"), Buffer.from("partial")]))

		const sawPartialFile = await waitFor(hasPartialFile, 500)
		stream.destroy(new Error("aborted"))
		await done

		expect(sawPartialFile).toBe(true)
		expect(res.statusCode).toBe(400)
		expect(fs.readdirSync(tempDir)).toEqual([])
	})

	it("rejects an unsafe file name without writing anything", async () => {
		const body = Buffer.concat([partHead(".."), Buffer.from("x"), partTail])
		const res = await send(uploadRequest(Readable.from([body])))

		expect(res.statusCode).toBe(400)
		expect(res.json()).toEqual({ ok: false, error: "Invalid file name" })
		expect(fs.readdirSync(tempDir)).toEqual([])
	})

	it("rejects part headers over 64 KB even when they end in the same chunk", async () => {
		const padded = Buffer.concat([
			partHead("big-headers.bin").subarray(0, -2),
			Buffer.from(`X-Pad: ${"a".repeat(70 * 1024)}\r\n\r\n`),
			Buffer.from("x"),
			partTail,
		])
		const res = await send(uploadRequest(Readable.from([padded])))

		expect(res.statusCode).toBe(400)
		expect(res.json().error).toBe("Error: Malformed multipart headers")
		expect(fs.readdirSync(tempDir)).toEqual([])
	})

	it.each([
		[0, 200],
		[1, 400],
		[4, 400],
	])(
		"gives the same answer for headers ending %i byte(s) past 64 KB however they are split",
		async (extra, status) => {
			const base = partHead("edge.bin").subarray(0, -2)
			const padLength =
				64 * 1024 + extra - base.length - "X-Pad: \r\n\r\n".length
			const headers = Buffer.concat([
				base,
				Buffer.from(`X-Pad: ${"a".repeat(padLength)}\r\n\r\n`),
			])
			const body = Buffer.concat([headers, Buffer.from("x"), partTail])
			// Whole, and split just after the first byte of the header terminator.
			const cut = headers.length - 3
			for (const chunks of [
				[body],
				[body.subarray(0, cut), body.subarray(cut)],
			]) {
				const res = await send(uploadRequest(Readable.from(chunks)))
				expect(res.statusCode).toBe(status)
			}
		},
	)

	it("removes staged bytes after a write error and never publishes the file", async () => {
		const create = fs.createWriteStream
		let writer: fs.WriteStream | undefined
		vi.spyOn(fs, "createWriteStream").mockImplementationOnce((file) => {
			writer = create(file)
			return writer
		})
		const input = new Readable({ read() {} })
		const done = send(uploadRequest(input))
		input.push(Buffer.concat([partHead("disk-full.bin"), Buffer.alloc(1024)]))
		try {
			expect(await waitFor(() => (writer?.bytesWritten ?? 0) > 0, 3000)).toBe(
				true,
			)
			writer?.destroy(new Error("disk full"))
			const res = await done
			expect(res.statusCode).toBe(400)
			expect(res.json().error).toContain("disk full")
			expect(fs.readdirSync(tempDir)).toEqual([])
		} finally {
			input.push(null)
		}
	})

	it("rejects a file name with a NUL byte before writing anything", async () => {
		const body = Buffer.concat([
			partHead("bad\u0000.bin"),
			Buffer.from("x"),
			partTail,
		])
		const res = await send(uploadRequest(Readable.from([body])))

		expect(res.statusCode).toBe(400)
		expect(fs.readdirSync(tempDir)).toEqual([])
	})

	it("answers 400 and cleans up when the file cannot be opened", async () => {
		const open = vi
			.spyOn(fs, "createWriteStream")
			.mockImplementationOnce(() => {
				throw new Error("open refused")
			})
		const res = await send(
			uploadRequest(
				Readable.from([partHead("valid.bin"), Buffer.from("x"), partTail]),
			),
		)

		expect(open).toHaveBeenCalledOnce()
		expect(res.statusCode).toBe(400)
		expect(res.json().error).toContain("open refused")
		expect(fs.readdirSync(tempDir)).toEqual([])
	})

	// Writes ~512 MB to the temp dir, so it only runs when opted in.
	it.runIf(process.env.REIN_LARGE_UPLOAD_TESTS === "1")(
		"accepts a body just under MAX_FILE_BYTES, past V8's string limit",
		async () => {
			const total = 536_870_900
			const head = partHead("near-limit.bin")
			const dataLength = total - head.length - partTail.length
			const fill = Buffer.alloc(16 * 1024 * 1024, 0x61)
			async function* body() {
				yield head
				for (let left = dataLength; left > 0; left -= fill.length) {
					yield fill.subarray(0, Math.min(left, fill.length))
				}
				yield partTail
			}

			const res = await send(
				uploadRequest(Readable.from(body()), {
					"content-length": String(total),
				}),
			)

			expect(res.statusCode).toBe(200)
			expect(fs.statSync(res.json().path as string).size).toBe(dataLength)
		},
		120_000,
	)
})
