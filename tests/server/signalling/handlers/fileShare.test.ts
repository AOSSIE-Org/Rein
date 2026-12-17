import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
	handleFileBrowse,
	handleFileDelete,
	handleFileDownload,
	handleFileUpload,
} from "@/server/signalling/handlers/fileShare.ts"

let currentUploadDir = ""

vi.mock("@/utils/configHelper.ts", () => ({
	getUploadDir: () => currentUploadDir,
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

class FakeResponse extends EventEmitter {
	statusCode = 0
	body = ""

	writeHead(status: number): this {
		this.statusCode = status
		return this
	}

	end(body?: string): this {
		this.body = body ?? ""
		this.emit("finish")
		return this
	}
}

function makeMalformedRequest(): IncomingMessage {
	return Object.assign(new EventEmitter(), {
		url: "http://[",
		headers: { host: "[" },
		socket: { remoteAddress: "127.0.0.1" },
	}) as unknown as IncomingMessage
}

function makeLoopbackRequest(url: string): IncomingMessage {
	return Object.assign(new EventEmitter(), {
		url,
		headers: { host: "localhost" },
		socket: { remoteAddress: "127.0.0.1" },
	}) as unknown as IncomingMessage
}

function makeMultipartUpload(name: string, content: string): IncomingMessage {
	const boundary = "X-DELETE-TEST"
	const body = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--${boundary}--\r\n`,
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

describe("file-share HTTP handlers", () => {
	let tmpUploadDir = ""

	beforeAll(() => {
		tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-delete-test-"))
		currentUploadDir = tmpUploadDir
	})

	afterAll(() => {
		if (tmpUploadDir) {
			fs.rmSync(tmpUploadDir, { recursive: true, force: true })
		}
	})

	it.each([
		["browse", handleFileBrowse],
		["download", handleFileDownload],
		["delete", handleFileDelete],
	])("returns 400 for malformed request URLs in %s", async (_name, handler) => {
		const response = new FakeResponse()

		await expect(
			Promise.resolve().then(() =>
				handler(makeMalformedRequest(), response as unknown as ServerResponse),
			),
		).resolves.toBeUndefined()

		expect(response.statusCode).toBe(400)
		expect(JSON.parse(response.body)).toEqual({
			error: "Invalid request URL",
		})
	})

	it("removes the uploaded file and its UUID folder from disk on DELETE", async () => {
		const uploadRes = new FakeResponse()
		await handleFileUpload(
			makeMultipartUpload("cleanup.txt", "delete-me"),
			uploadRes as unknown as ServerResponse,
			"phone",
		)
		expect(uploadRes.statusCode).toBe(200)
		const { fileId, path: diskPath } = JSON.parse(uploadRes.body) as {
			fileId: string
			path: string
		}
		const uuidDir = path.dirname(diskPath)
		expect(fs.existsSync(diskPath)).toBe(true)
		expect(fs.existsSync(uuidDir)).toBe(true)

		const delRes = new FakeResponse()
		handleFileDelete(
			makeLoopbackRequest(`/api/files?fileId=${fileId}`),
			delRes as unknown as ServerResponse,
		)
		expect(delRes.statusCode).toBe(200)
		expect(JSON.parse(delRes.body)).toEqual({ ok: true })
		expect(fs.existsSync(diskPath)).toBe(false)
		expect(fs.existsSync(uuidDir)).toBe(false)
	})

	it("returns 200 when deleting a tracked file whose disk copy is already missing", async () => {
		const uploadRes = new FakeResponse()
		await handleFileUpload(
			makeMultipartUpload("already-gone.txt", "bye"),
			uploadRes as unknown as ServerResponse,
			"phone",
		)
		const { fileId, path: diskPath } = JSON.parse(uploadRes.body) as {
			fileId: string
			path: string
		}
		fs.rmSync(path.dirname(diskPath), { recursive: true, force: true })

		const delRes = new FakeResponse()
		handleFileDelete(
			makeLoopbackRequest(`/api/files?fileId=${fileId}`),
			delRes as unknown as ServerResponse,
		)
		expect(delRes.statusCode).toBe(200)
		expect(JSON.parse(delRes.body)).toEqual({ ok: true })
	})

	it("returns 404 when deleting an unknown fileId", () => {
		const delRes = new FakeResponse()
		handleFileDelete(
			makeLoopbackRequest("/api/files?fileId=nonexistent-id"),
			delRes as unknown as ServerResponse,
		)
		expect(delRes.statusCode).toBe(404)
		expect(JSON.parse(delRes.body)).toEqual({ error: "File not found" })
	})
})
