import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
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

	const hasPartialFile = () =>
		fs
			.readdirSync(tempDir)
			.some((dir) => fs.readdirSync(path.join(tempDir, dir)).length > 0)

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

	it("answers 400 and cleans up when the file cannot be opened", async () => {
		// Node refuses paths with a NUL byte synchronously in createWriteStream.
		const body = Buffer.concat([
			partHead("bad\u0000.bin"),
			Buffer.from("x"),
			partTail,
		])
		const res = await send(uploadRequest(Readable.from([body])))

		expect(res.statusCode).toBe(400)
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
