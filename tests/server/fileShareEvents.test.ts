import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { IncomingMessage, ServerResponse } from "node:http"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	handleFileDelete,
	handleFileDownload,
	handleFileEvents,
	handleFileUpload,
} from "@/server/signalling/handlers/fileShare.ts"

const uploadDirectory = vi.hoisted(() => ({ path: "" }))

vi.mock("@/utils/configHelper.ts", () => ({
	getUploadDir: () => uploadDirectory.path,
	withServerConfigLock: <T>(operation: () => T | Promise<T>) =>
		Promise.resolve(operation()),
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

function loopbackRequest(
	url: string,
	extra: Partial<IncomingMessage> = {},
): IncomingMessage {
	const req = new Readable({ read() {} }) as Readable & Partial<IncomingMessage>
	Object.assign(req, {
		url,
		headers: { host: "localhost" },
		socket: { remoteAddress: "127.0.0.1" },
		...extra,
	})
	return req as unknown as IncomingMessage
}

function multipartUpload(name: string): IncomingMessage {
	const boundary = "X-BOUNDARY"
	const body = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${boundary}--\r\n`,
	)
	const req = Readable.from([body]) as Readable & Partial<IncomingMessage>
	Object.assign(req, {
		url: "/api/files/upload",
		headers: {
			host: "localhost",
			"content-type": `multipart/form-data; boundary=${boundary}`,
		},
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req as unknown as IncomingMessage
}

class FakeResponse extends EventEmitter {
	statusCode = 0
	headersSent = false
	writes: string[] = []
	ended = false
	private readonly headers = new Map<string, string | number>()
	/** Make writes of `data:` events throw, like a socket that has gone away. */
	failDataWrites = false
	/** Simulate Node's write() backpressure return value for data events. */
	backpressureDataWrites = false
	setHeader(name: string, value: string | number) {
		this.headers.set(name.toLowerCase(), value)
		return this
	}
	getHeader(name: string) {
		return this.headers.get(name.toLowerCase())
	}
	writeHead(status: number, _headers?: Record<string, string | number>) {
		this.statusCode = status
		this.headersSent = true
		return this
	}
	write(chunk: string | Uint8Array) {
		if (this.failDataWrites && String(chunk).startsWith("data: ")) {
			throw new Error("socket closed")
		}
		this.writes.push(String(chunk))
		return !(this.backpressureDataWrites && String(chunk).startsWith("data: "))
	}
	end(chunk?: string) {
		this.ended = true
		if (chunk) this.writes.push(String(chunk))
	}
	destroy(_error?: Error) {
		this.end()
		return this
	}
	/** The JSON `data:` events written to the stream, in order. */
	events(): Array<Record<string, unknown>> {
		return this.writes
			.filter((w) => w.startsWith("data: "))
			.map((w) => JSON.parse(w.slice(6)))
	}
}

interface FileShareResponseDouble {
	statusCode: number
	headersSent: boolean
	setHeader(name: string, value: string | number): unknown
	writeHead(status: number, headers?: Record<string, string | number>): unknown
	write(chunk: string | Uint8Array): boolean
	end(chunk?: string | Uint8Array): unknown
	on: EventEmitter["on"]
	destroy(error?: Error): this
}

function asResponse(response: FileShareResponseDouble): ServerResponse {
	return response as unknown as ServerResponse
}

async function upload(name: string): Promise<string> {
	const res = new FakeResponse()
	await handleFileUpload(multipartUpload(name), asResponse(res), "phone")
	return JSON.parse(res.writes.join("")).fileId
}

async function remove(fileId: string) {
	const res = new FakeResponse()
	await handleFileDelete(
		loopbackRequest(`/api/files?fileId=${fileId}`),
		asResponse(res),
	)
}

describe("file share event stream", () => {
	const streams: FakeResponse[] = []
	let tempDir: string

	async function connect(): Promise<FakeResponse> {
		const res = new FakeResponse()
		streams.push(res)
		await handleFileEvents(
			loopbackRequest("/api/files/events"),
			asResponse(res),
		)
		return res
	}

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-file-events-"))
		uploadDirectory.path = tempDir
		vi.useFakeTimers()
	})

	afterEach(async () => {
		// Closing a stream stops its keep-alive timer.
		for (const res of streams.splice(0)) res.emit("close")
		vi.useRealTimers()
		vi.restoreAllMocks()
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it("sends the current files as one snapshot when a client connects", async () => {
		const a = await upload("a.txt")
		const b = await upload("b.txt")

		const res = await connect()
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
		const before = await connect()
		before.emit("close")

		// While A is away, the file is deleted. A never sees file-deleted.
		await remove(gone)

		// A reconnects.
		const events = (await connect()).events()
		const ids = (events[0].files as Array<{ fileId: string }>).map(
			(f) => f.fileId,
		)
		expect(ids).toContain(kept)
		expect(ids).not.toContain(gone)
	})

	it("keeps sending later changes as separate events after the snapshot", async () => {
		const res = await connect()
		const added = await upload("late.txt")
		await remove(added)

		const types = res.events().map((e) => e.type)
		expect(types).toEqual(["snapshot", "incoming-file", "file-deleted"])
		expect(res.events()[1].fileId).toBe(added)
	})

	it("waits for drain and queues later events when a live write applies backpressure", async () => {
		const res = await connect()
		res.backpressureDataWrites = true

		const first = await upload("slow-client.txt")
		const eventsAfterFirstWrite = res.events().length
		expect(res.ended).toBe(false)
		const second = await upload("queued-while-backpressured.txt")
		expect(res.events()).toHaveLength(eventsAfterFirstWrite)

		res.backpressureDataWrites = false
		res.emit("drain")
		await vi.waitFor(() => {
			expect(res.events().map((event) => event.fileId)).toContain(second)
		})
		expect(res.events().map((event) => event.fileId)).toContain(first)
		expect(res.ended).toBe(false)

		const third = await upload("after-drain.txt")
		expect(res.events().at(-1)?.fileId).toBe(third)
	})

	it("queues live file changes until the async snapshot has been sent", async () => {
		await upload("before-snapshot.txt")
		const realStat = fs.promises.stat.bind(fs.promises)
		let enteredResolver = () => {}
		let releaseResolver = () => {}
		const entered = new Promise<void>((resolve) => {
			enteredResolver = resolve
		})
		const blocked = new Promise<void>((resolve) => {
			releaseResolver = resolve
		})
		let delayed = false
		vi.spyOn(fs.promises, "stat").mockImplementation(
			async (target, options) => {
				if (
					!delayed &&
					typeof target === "string" &&
					target.endsWith(`${path.sep}before-snapshot.txt`)
				) {
					delayed = true
					enteredResolver()
					await blocked
				}
				return realStat(target, options)
			},
		)

		const res = new FakeResponse()
		streams.push(res)
		const snapshot = handleFileEvents(
			loopbackRequest("/api/files/events"),
			asResponse(res),
		)
		await entered
		const duringSnapshot = await upload("during-snapshot.txt")
		releaseResolver()
		await snapshot

		const events = res.events()
		expect(events.map((event) => event.type)).toEqual([
			"snapshot",
			"incoming-file",
		])
		expect(events[1].fileId).toBe(duringSnapshot)
	})

	it("waits for drain before flushing events queued behind a backpressured snapshot", async () => {
		await upload("snapshot-file.txt")
		const res = new FakeResponse()
		res.backpressureDataWrites = true
		streams.push(res)

		const snapshot = handleFileEvents(
			loopbackRequest("/api/files/events"),
			asResponse(res),
		)
		await vi.waitFor(() => {
			expect(res.events().map((event) => event.type)).toEqual(["snapshot"])
		})
		expect(res.ended).toBe(false)

		const queuedFileId = await upload("queued-behind-snapshot.txt")
		expect(res.events().map((event) => event.type)).toEqual(["snapshot"])

		res.backpressureDataWrites = false
		res.emit("drain")
		await snapshot
		expect(res.events().map((event) => event.type)).toEqual([
			"snapshot",
			"incoming-file",
		])
		expect(res.events()[1].fileId).toBe(queuedFileId)
		expect(res.ended).toBe(false)

		const laterFileId = await upload("after-snapshot-drain.txt")
		expect(res.events().at(-1)?.fileId).toBe(laterFileId)
	})
	it("streams file from disk when downloaded by fileId", async () => {
		const fileId = await upload("stream-test.txt")
		const open = fs.promises.open.bind(fs.promises)
		const handleStreams: fs.ReadStream[] = []
		let streamEnded: Promise<void> | null = null
		const openSpy = vi
			.spyOn(fs.promises, "open")
			.mockImplementation(async (target, flags, mode) => {
				const handle = await open(target, flags, mode)
				const createStream = handle.createReadStream.bind(handle)
				vi.spyOn(handle, "createReadStream").mockImplementation((options) => {
					const stream = createStream(options)
					handleStreams.push(stream)
					streamEnded = new Promise<void>((resolve, reject) => {
						stream.once("end", resolve)
						stream.once("error", reject)
					})
					return stream
				})
				return handle
			})

		const res = new FakeResponse()
		await handleFileDownload(
			loopbackRequest(`/api/files/download?fileId=${fileId}`),
			asResponse(res),
		)
		expect(handleStreams).toHaveLength(1)
		if (!streamEnded) throw new Error("Download stream did not start")
		await streamEnded

		expect(res.statusCode).toBe(200)
		expect(openSpy).toHaveBeenCalledOnce()
		expect(handleStreams[0]).toBeInstanceOf(fs.ReadStream)
		expect(res.writes).toContain("hello")
	})

	it("destroys the readStream when response closes before stream finishes", async () => {
		const fileId = await upload("cancel-test.txt")
		const open = fs.promises.open.bind(fs.promises)
		const streams: fs.ReadStream[] = []
		vi.spyOn(fs.promises, "open").mockImplementation(
			async (target, flags, mode) => {
				const handle = await open(target, flags, mode)
				const createStream = handle.createReadStream.bind(handle)
				vi.spyOn(handle, "createReadStream").mockImplementation((options) => {
					const stream = createStream(options)
					streams.push(stream)
					return stream
				})
				return handle
			},
		)

		const res = new FakeResponse()
		await handleFileDownload(
			loopbackRequest(`/api/files/download?fileId=${fileId}`),
			asResponse(res),
		)

		const destroySpy = vi.spyOn(streams[0], "destroy")
		res.emit("close")

		expect(destroySpy).toHaveBeenCalled()
	})

	it("returns 404 when fileId does not exist on disk during download", async () => {
		const fileId = await upload("missing.txt")
		vi.spyOn(fs.promises, "open").mockRejectedValue(
			Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
		)

		const res = new FakeResponse()
		await handleFileDownload(
			loopbackRequest(`/api/files/download?fileId=${fileId}`),
			asResponse(res),
		)

		expect(res.statusCode).toBe(404)
		expect(JSON.parse(res.writes.join(""))).toEqual({
			error: "File not found on disk",
		})
	})
})
