import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/utils/configHelper.ts", () => ({
	getUploadDir: () => "/tmp/rein-attribution-test",
}))

vi.mock("@/server/tokenStore.ts", () => ({
	isKnownToken: (t: string) => t === "valid-lan-token",
}))

const loggerInfoMock = vi.fn()
vi.mock("@/utils/logger.ts", () => ({
	default: {
		info: (...args: unknown[]) => loggerInfoMock(...args),
		error: vi.fn(),
		warn: vi.fn(),
		debug: vi.fn(),
	},
}))

import {
	handleFileDelete,
	handleFileEvents,
	handleFileList,
	handleFileUpload,
	resolveUploader,
} from "@/server/signalling/handlers/fileShare.ts"

class FakeResponse extends EventEmitter {
	statusCode = 0
	writes: string[] = []
	writeHead(status: number) {
		this.statusCode = status
		return this
	}
	write(chunk: string) {
		this.writes.push(String(chunk))
		return true
	}
	end(chunk?: string) {
		if (chunk) this.writes.push(String(chunk))
	}
	json(): Record<string, unknown> {
		return JSON.parse(this.writes.join("")) as Record<string, unknown>
	}
	events(): Array<Record<string, unknown>> {
		return this.writes
			.filter((w) => w.startsWith("data: "))
			.map((w) => JSON.parse(w.slice(6)) as Record<string, unknown>)
	}
}

function makeUploadReq(opts: {
	name: string
	remoteAddress?: string
	headers?: Record<string, string>
}): IncomingMessage {
	const boundary = "ATTRIB-BOUNDARY"
	const payload = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${opts.name}"\r\nContent-Type: text/plain\r\n\r\ncontent\r\n--${boundary}--\r\n`,
	)
	const req = Readable.from([payload]) as unknown as IncomingMessage
	Object.assign(req, {
		url: "/api/files/upload",
		headers: {
			host: "localhost",
			"content-type": `multipart/form-data; boundary=${boundary}`,
			...opts.headers,
		},
		socket: { remoteAddress: opts.remoteAddress },
	})
	return req
}

function makeLoopbackReq(url: string): IncomingMessage {
	const req = new Readable({ read() {} }) as unknown as IncomingMessage
	Object.assign(req, {
		url,
		headers: { host: "localhost" },
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req
}

describe("resolveUploader", () => {
	it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1"])(
		"attributes loopback address %s to host",
		(remoteAddress) => {
			const req = {
				socket: { remoteAddress },
				headers: {},
			} as unknown as IncomingMessage
			expect(resolveUploader(req)).toBe("host")
		},
	)

	it.each([
		"192.168.1.42",
		"::ffff:192.168.1.42",
		"10.0.0.15",
		"fe80::1",
		undefined,
	])(
		"attributes non-loopback or missing address %s to remote",
		(remoteAddress) => {
			const req = {
				socket: { remoteAddress },
				headers: { "x-forwarded-for": "127.0.0.1" },
			} as unknown as IncomingMessage
			expect(resolveUploader(req)).toBe("remote")
		},
	)
})

describe("handleFileUpload uploader attribution", () => {
	const createdIds: string[] = []
	const streams: FakeResponse[] = []

	beforeEach(() => {
		loggerInfoMock.mockClear()
		vi.spyOn(fs.promises, "mkdir").mockResolvedValue(undefined)
		vi.spyOn(fs.promises, "writeFile").mockResolvedValue(undefined)
	})

	afterEach(() => {
		for (const stream of streams.splice(0)) {
			stream.emit("close")
		}
		for (const id of createdIds.splice(0)) {
			const res = new FakeResponse()
			handleFileDelete(
				makeLoopbackReq(`/api/files?fileId=${id}`),
				res as unknown as ServerResponse,
			)
		}
		vi.restoreAllMocks()
	})

	it("attributes uploads from a remote LAN client to remote across list, SSE, and logs", async () => {
		const sseRes = new FakeResponse()
		streams.push(sseRes)
		handleFileEvents(
			makeLoopbackReq("/api/files/events"),
			sseRes as unknown as ServerResponse,
		)

		const uploadRes = new FakeResponse()
		await handleFileUpload(
			makeUploadReq({
				name: "from-phone.txt",
				remoteAddress: "192.168.1.50",
				headers: { authorization: "Bearer valid-lan-token" },
			}),
			uploadRes as unknown as ServerResponse,
		)

		expect(uploadRes.statusCode).toBe(200)
		const fileId = String(uploadRes.json().fileId)
		createdIds.push(fileId)

		const listRes = new FakeResponse()
		handleFileList(
			makeLoopbackReq("/api/files/list"),
			listRes as unknown as ServerResponse,
		)
		const files = listRes.json().files as Array<{
			id: string
			uploadedBy: string
		}>
		expect(files.find((f) => f.id === fileId)?.uploadedBy).toBe("remote")

		const incomingEvent = sseRes
			.events()
			.find((e) => e.type === "incoming-file" && e.fileId === fileId)
		expect(incomingEvent?.uploadedBy).toBe("remote")

		expect(loggerInfoMock).toHaveBeenCalledWith(
			expect.stringContaining("by remote"),
		)
	})

	it("attributes uploads from loopback to host across list, SSE, and logs", async () => {
		const sseRes = new FakeResponse()
		streams.push(sseRes)
		handleFileEvents(
			makeLoopbackReq("/api/files/events"),
			sseRes as unknown as ServerResponse,
		)

		const uploadRes = new FakeResponse()
		await handleFileUpload(
			makeUploadReq({
				name: "from-host.txt",
				remoteAddress: "::1",
			}),
			uploadRes as unknown as ServerResponse,
		)

		expect(uploadRes.statusCode).toBe(200)
		const fileId = String(uploadRes.json().fileId)
		createdIds.push(fileId)

		const listRes = new FakeResponse()
		handleFileList(
			makeLoopbackReq("/api/files/list"),
			listRes as unknown as ServerResponse,
		)
		const files = listRes.json().files as Array<{
			id: string
			uploadedBy: string
		}>
		expect(files.find((f) => f.id === fileId)?.uploadedBy).toBe("host")

		const incomingEvent = sseRes
			.events()
			.find((e) => e.type === "incoming-file" && e.fileId === fileId)
		expect(incomingEvent?.uploadedBy).toBe("host")

		expect(loggerInfoMock).toHaveBeenCalledWith(
			expect.stringContaining("by host"),
		)
	})

	it("captures uploader before streaming so early socket address loss preserves host attribution", async () => {
		const boundary = "EARLY-CLOSE-BOUNDARY"
		const payload = Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="early.txt"\r\nContent-Type: text/plain\r\n\r\ndata\r\n--${boundary}--\r\n`,
		)
		const socket: { remoteAddress?: string } = { remoteAddress: "127.0.0.1" }
		const req = new EventEmitter() as EventEmitter & {
			url: string
			headers: Record<string, string>
			socket: { remoteAddress?: string }
			destroy: () => void
		}
		req.url = "/api/files/upload"
		req.headers = {
			host: "localhost",
			"content-type": `multipart/form-data; boundary=${boundary}`,
		}
		req.socket = socket
		req.destroy = vi.fn()

		const uploadRes = new FakeResponse()
		const uploadPromise = handleFileUpload(
			req as unknown as IncomingMessage,
			uploadRes as unknown as ServerResponse,
		)

		// Simulate socket losing remoteAddress while body is still being parsed
		socket.remoteAddress = undefined
		req.emit("data", payload)
		req.emit("end")
		await uploadPromise

		expect(uploadRes.statusCode).toBe(200)
		const fileId = String(uploadRes.json().fileId)
		createdIds.push(fileId)

		const listRes = new FakeResponse()
		handleFileList(
			makeLoopbackReq("/api/files/list"),
			listRes as unknown as ServerResponse,
		)
		const files = listRes.json().files as Array<{
			id: string
			uploadedBy: string
		}>
		expect(files.find((f) => f.id === fileId)?.uploadedBy).toBe("host")
	})

	it("falls back to request origin when explicit uploadedBy is blank whitespace", async () => {
		const uploadRes = new FakeResponse()
		await handleFileUpload(
			makeUploadReq({
				name: "blank-override.txt",
				remoteAddress: "192.168.1.99",
				headers: { authorization: "Bearer valid-lan-token" },
			}),
			uploadRes as unknown as ServerResponse,
			"   ",
		)

		expect(uploadRes.statusCode).toBe(200)
		const fileId = String(uploadRes.json().fileId)
		createdIds.push(fileId)

		const listRes = new FakeResponse()
		handleFileList(
			makeLoopbackReq("/api/files/list"),
			listRes as unknown as ServerResponse,
		)
		const files = listRes.json().files as Array<{
			id: string
			uploadedBy: string
		}>
		expect(files.find((f) => f.id === fileId)?.uploadedBy).toBe("remote")
	})
})
