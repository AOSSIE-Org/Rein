import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable, Writable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	handleFileDelete,
	handleFileList,
	handleFileUpload,
} from "@/server/signalling/handlers/fileShare.ts"

const state = vi.hoisted(() => ({ root: "" }))

vi.mock("@/utils/configHelper.ts", () => ({
	getUploadDir: () => state.root,
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

class MockResponse extends Writable {
	statusCode = 0
	chunks: Buffer[] = []

	writeHead(status: number) {
		this.statusCode = status
		return this
	}

	_write(chunk: Buffer, _encoding: BufferEncoding, done: () => void) {
		this.chunks.push(Buffer.from(chunk))
		done()
	}

	jsonBody<T>(): T {
		return JSON.parse(Buffer.concat(this.chunks).toString("utf8")) as T
	}
}

function loopbackRequest(url: string): IncomingMessage {
	const req = new Readable({ read() {} }) as unknown as IncomingMessage
	Object.assign(req, {
		url,
		headers: { host: "localhost" },
		socket: { remoteAddress: "127.0.0.1" },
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

const asResponse = (res: MockResponse) => res as unknown as ServerResponse

async function upload(name: string): Promise<{ fileId: string; path: string }> {
	const res = new MockResponse()
	await handleFileUpload(multipartUpload(name), asResponse(res), "phone")
	return res.jsonBody<{ fileId: string; path: string }>()
}

async function remove(fileId: string): Promise<MockResponse> {
	const res = new MockResponse()
	await handleFileDelete(
		loopbackRequest(`/api/files?fileId=${fileId}`),
		asResponse(res),
	)
	return res
}

function listedIds(): string[] {
	const res = new MockResponse()
	handleFileList(loopbackRequest("/api/files/list"), asResponse(res))
	return res.jsonBody<{ files: { id: string }[] }>().files.map((f) => f.id)
}

describe("deleting a shared file", () => {
	let root: string

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "rein-share-"))
		state.root = root
	})

	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true })
	})

	it("removes the file from the host disk and from the list", async () => {
		const stored = await upload("bye.txt")
		expect(fs.existsSync(stored.path)).toBe(true)

		const res = await remove(stored.fileId)

		expect(res.statusCode).toBe(200)
		expect(res.jsonBody()).toEqual({ ok: true })
		expect(fs.existsSync(stored.path)).toBe(false)
		expect(listedIds()).not.toContain(stored.fileId)
	})

	it("removes the per-upload directory so deleted uploads stop leaking", async () => {
		const stored = await upload("dir.txt")
		const uploadFolder = path.dirname(stored.path)
		expect(fs.existsSync(uploadFolder)).toBe(true)

		await remove(stored.fileId)

		expect(fs.existsSync(uploadFolder)).toBe(false)
	})

	it("keeps files placed in the upload directory by the host", async () => {
		const stored = await upload("mine.txt")
		const uploadFolder = path.dirname(stored.path)
		const sibling = path.join(uploadFolder, "host-notes.txt")
		fs.writeFileSync(sibling, "not ours")

		await remove(stored.fileId)

		expect(fs.existsSync(stored.path)).toBe(false)
		expect(fs.existsSync(sibling)).toBe(true)
		expect(fs.existsSync(uploadFolder)).toBe(true)
	})

	it("still reports success when the file is already gone from disk", async () => {
		const stored = await upload("gone.txt")
		fs.unlinkSync(stored.path)

		const res = await remove(stored.fileId)

		expect(res.statusCode).toBe(200)
		expect(res.jsonBody()).toEqual({ ok: true })
		expect(listedIds()).not.toContain(stored.fileId)
	})

	it("keeps the other uploads on disk", async () => {
		const kept = await upload("kept.txt")
		const removed = await upload("removed.txt")

		await remove(removed.fileId)

		expect(fs.existsSync(kept.path)).toBe(true)
		expect(fs.existsSync(removed.path)).toBe(false)
	})

	it("keeps the record and reports a failure when unlink fails", async () => {
		const stored = await upload("stuck.txt")
		// Replace the file with a non-empty directory: unlink now fails with
		// EPERM/EISDIR instead of ENOENT, so the deletion must not be reported
		// as success and the record has to stay retryable.
		fs.unlinkSync(stored.path)
		fs.mkdirSync(stored.path)
		fs.writeFileSync(path.join(stored.path, "inner.txt"), "x")

		const res = await remove(stored.fileId)

		expect(res.statusCode).toBe(500)
		expect(listedIds()).toContain(stored.fileId)
	})

	it("answers 404 for an unknown file id", async () => {
		const res = await remove("does-not-exist")

		expect(res.statusCode).toBe(404)
	})
})
