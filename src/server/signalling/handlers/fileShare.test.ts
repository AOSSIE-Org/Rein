import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getUploadDir } from "../../../utils/configHelper.ts"
import {
	handleFileBrowse,
	handleFileDelete,
	handleFileDownload,
	handleFileUpload,
} from "./fileShare.ts"

vi.mock("../../../utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))

vi.mock("../../../utils/configHelper.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../utils/configHelper.ts")>()),
	getUploadDir: vi.fn(),
}))

vi.mock("../utils.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../utils.ts")>()),
	requireAuth: vi.fn(() => true),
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

describe("file-share HTTP handlers", () => {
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
})

function makeUploadRequest(fileName: string, content: string): IncomingMessage {
	const boundary = "testboundary"
	const body = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--${boundary}--\r\n`,
	)
	const request = Object.assign(new PassThrough(), {
		headers: {
			"content-type": `multipart/form-data; boundary=${boundary}`,
			"content-length": String(body.length),
		},
		socket: { remoteAddress: "127.0.0.1" },
	})
	request.end(body)
	return request as unknown as IncomingMessage
}

async function upload(fileName: string, content = "hello") {
	const response = new FakeResponse()
	await handleFileUpload(
		makeUploadRequest(fileName, content),
		response as unknown as ServerResponse,
		"host",
	)
	return { status: response.statusCode, body: JSON.parse(response.body) }
}

function systemError(code: string): NodeJS.ErrnoException {
	return Object.assign(new Error(`${code}: simulated failure`), { code })
}

describe("handleFileUpload", () => {
	let uploadDir: string

	beforeEach(() => {
		uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-"))
		vi.mocked(getUploadDir).mockReturnValue(uploadDir)
	})

	afterEach(() => {
		vi.restoreAllMocks()
		fs.rmSync(uploadDir, { recursive: true, force: true })
	})

	it("leaves no directory behind when the file name is too long", async () => {
		const { status, body } = await upload(`${"a".repeat(300)}.txt`)

		expect(status).toBe(400)
		expect(body).toMatchObject({ ok: false })
		expect(body.error).toContain("ENAMETOOLONG")
		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("leaves no directory behind when the write fails", async () => {
		vi.spyOn(fs.promises, "writeFile").mockRejectedValue(systemError("ENOSPC"))

		const { status, body } = await upload("notes.txt")

		expect(status).toBe(400)
		expect(body).toMatchObject({ ok: false })
		expect(body.error).toContain("ENOSPC")
		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("keeps the uploaded file on success", async () => {
		const { status, body } = await upload("notes.txt", "hello")

		expect(status).toBe(200)
		expect(body.path).toBe(path.join(uploadDir, body.fileId, "notes.txt"))
		expect(fs.readFileSync(body.path, "utf8")).toBe("hello")
	})

	it("reports the write error when cleanup also fails", async () => {
		vi.spyOn(fs.promises, "writeFile").mockRejectedValue(systemError("ENOSPC"))
		const rmdir = vi
			.spyOn(fs.promises, "rmdir")
			.mockRejectedValue(systemError("EACCES"))

		const { status, body } = await upload("notes.txt")

		expect(rmdir).toHaveBeenCalledOnce()
		expect(status).toBe(400)
		expect(body.error).toContain("ENOSPC")
		expect(body.error).not.toContain("EACCES")
	})

	it("removes only the failed upload's directory", async () => {
		const existingDir = path.join(uploadDir, "existing")
		const existingFile = path.join(existingDir, "keep.txt")
		fs.mkdirSync(existingDir)
		fs.writeFileSync(existingFile, "keep")
		vi.spyOn(fs.promises, "writeFile").mockRejectedValue(systemError("ENOSPC"))

		const { status } = await upload("notes.txt")

		expect(status).toBe(400)
		expect(fs.readdirSync(uploadDir)).toEqual(["existing"])
		expect(fs.readFileSync(existingFile, "utf8")).toBe("keep")
	})
})
