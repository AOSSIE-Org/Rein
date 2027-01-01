import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable, Writable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { handleFileUpload } from "@/server/signalling/handlers/fileShare.ts"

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

async function attempt(name: string): Promise<MockResponse> {
	const res = new MockResponse()
	await handleFileUpload(multipartUpload(name), asResponse(res), "phone")
	return res
}

describe("an upload that fails to write", () => {
	let root: string

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-cleanup-"))
		state.root = root
	})

	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true })
	})

	it("does not leave the per-upload directory behind", async () => {
		// 300 characters is past the per-component limit on every platform we
		// support, so writeFile fails after the upload directory was created.
		const res = await attempt(`${"a".repeat(300)}.txt`)

		expect(res.statusCode).toBe(400)
		expect(fs.readdirSync(root)).toEqual([])
	})

	it("does not leave the per-upload directory behind when the write fails", async () => {
		// Uploads stream to disk: fail the file write itself, as a full disk does.
		const realCreateWriteStream = fs.createWriteStream
		const create = vi
			.spyOn(fs, "createWriteStream")
			.mockImplementationOnce((...args) => {
				const stream = realCreateWriteStream(
					...(args as Parameters<typeof fs.createWriteStream>),
				)
				const noSpace = (_chunk: unknown, _enc: unknown, done?: unknown) => {
					const cb = (typeof _enc === "function" ? _enc : done) as (
						err: Error,
					) => void
					cb(Object.assign(new Error("no space left"), { code: "ENOSPC" }))
				}
				Object.assign(stream, { _write: noSpace, _writev: noSpace })
				return stream
			})

		const res = await attempt("disk-full.txt")
		create.mockRestore()

		expect(res.statusCode).toBe(400)
		expect(fs.readdirSync(root)).toEqual([])
	})
})
