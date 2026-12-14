import { IncomingMessage, ServerResponse } from "node:http"
import fs from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Socket } from "node:net"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
	handleFileDownload,
	handleFileUpload,
} from "@/server/signalling/handlers/fileShare.ts"

const testState = vi.hoisted(() => ({ uploadDir: "" }))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn() },
}))

vi.mock("@/utils/configHelper.ts", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/utils/configHelper.ts")>()
	return {
		...actual,
		getUploadDir: () => testState.uploadDir,
	}
})

function createRequest(
	url: string,
	body?: Buffer,
	contentType?: string,
): IncomingMessage {
	const socket = new Socket()
	Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" })
	const req = new IncomingMessage(socket)
	req.url = url
	if (contentType) req.headers["content-type"] = contentType
	if (body) {
		req.push(body)
		req.push(null)
	}
	return req
}

class MemorySocket extends Socket {
	readonly chunks: Buffer[] = []

	override _writev(
		chunks: { chunk: Uint8Array; encoding: BufferEncoding }[],
		callback: (error?: Error | null) => void,
	): void {
		for (const { chunk } of chunks) this.chunks.push(Buffer.from(chunk))
		callback()
	}

	override _write(
		chunk: Uint8Array,
		_encoding: BufferEncoding,
		callback: (error?: Error | null) => void,
	): void {
		this.chunks.push(Buffer.from(chunk))
		callback()
	}
}

function createResponse(req: IncomingMessage): {
	response: ServerResponse
	socket: MemorySocket
} {
	const socket = new MemorySocket()
	const response = new ServerResponse(req)
	response.assignSocket(socket)
	vi.spyOn(response, "writeHead")
	return { response, socket }
}

afterEach(async () => {
	vi.restoreAllMocks()
	if (testState.uploadDir)
		await rm(testState.uploadDir, { recursive: true, force: true })
	testState.uploadDir = ""
})

describe("file sharing", () => {
	it("returns an HTTP error and closes the reader for an invalid MIME header", async () => {
		testState.uploadDir = await mkdtemp(path.join(tmpdir(), "rein-file-share-"))
		const boundary = "rein-invalid-header"
		const request = createRequest(
			"/api/files/upload",
			Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="invalid.txt"\r\nContent-Type: text/plain\u0001\r\n\r\npayload\r\n--${boundary}--\r\n`,
			),
			`multipart/form-data; boundary=${boundary}`,
		)
		const uploadResponse = createResponse(request).response
		const uploadEnd = vi.spyOn(uploadResponse, "end")
		await handleFileUpload(request, uploadResponse, "host")
		expect(uploadResponse.statusCode).toBe(200)
		const payload: { fileId: string } = JSON.parse(
			String(uploadEnd.mock.calls[0]?.[0]),
		)
		const downloadRequest = createRequest(
			`/api/files/download?fileId=${payload.fileId}`,
		)
		const { response, socket } = createResponse(downloadRequest)
		const streamSpy = vi.spyOn(fs, "createReadStream")
		const finished = new Promise<void>((resolve) =>
			response.once("finish", resolve),
		)
		handleFileDownload(downloadRequest, response)
		const reader = streamSpy.mock.results[0]?.value
		if (!reader) throw new Error("Expected a disk reader")
		const closed = new Promise<void>((resolve) => reader.once("close", resolve))
		await Promise.all([finished, closed])

		expect(response.statusCode).toBe(500)
		expect(reader.destroyed).toBe(true)
		const rawResponse = Buffer.concat(socket.chunks).toString()
		expect(rawResponse).toContain("HTTP/1.1 500")
		expect(rawResponse).toContain('"error":"Failed to stream file"')
	})

	it("streams fileId downloads from disk instead of retaining file data", async () => {
		testState.uploadDir = await mkdtemp(path.join(tmpdir(), "rein-file-share-"))
		const boundary = "rein-test-boundary"
		const body = Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="hello.txt"\r\nContent-Type: text/plain\r\n\r\nhello from disk\r\n--${boundary}--\r\n`,
		)
		const uploadRequest = createRequest(
			"/api/files/upload",
			body,
			`multipart/form-data; boundary=${boundary}`,
		)
		const uploadResponse = createResponse(uploadRequest).response
		const uploadEnd = vi.spyOn(uploadResponse, "end")

		await handleFileUpload(uploadRequest, uploadResponse, "host")

		const uploadPayload = JSON.parse(String(uploadEnd.mock.calls[0]?.[0])) as {
			fileId: string
			path: string
		}
		expect(path.basename(path.dirname(uploadPayload.path))).toBe(
			uploadPayload.fileId,
		)
		const secondBody = Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="hello.txt"\r\nContent-Type: text/plain\r\n\r\nsecond upload\r\n--${boundary}--\r\n`,
		)
		const secondRequest = createRequest(
			"/api/files/upload",
			secondBody,
			`multipart/form-data; boundary=${boundary}`,
		)
		const secondResponse = createResponse(secondRequest).response
		const secondEnd = vi.spyOn(secondResponse, "end")
		await handleFileUpload(secondRequest, secondResponse, "host")
		const secondPayload = JSON.parse(String(secondEnd.mock.calls[0]?.[0])) as {
			path: string
		}
		expect(secondPayload.path).not.toBe(uploadPayload.path)
		expect(await readFile(uploadPayload.path, "utf8")).toBe("hello from disk")

		const downloadRequest = createRequest(
			`/api/files/download?fileId=${uploadPayload.fileId}`,
		)
		const downloadSocket = createResponse(downloadRequest)
		const downloadResponse = downloadSocket.response
		const createReadStreamSpy = vi.spyOn(fs, "createReadStream")
		handleFileDownload(downloadRequest, downloadResponse)
		await new Promise<void>((resolve) =>
			downloadResponse.once("finish", resolve),
		)

		const rawResponse = Buffer.concat(downloadSocket.socket.chunks)
		const bodyStart = rawResponse.indexOf(Buffer.from("\r\n\r\n")) + 4
		expect(rawResponse.subarray(bodyStart).toString()).toBe("hello from disk")
		expect(createReadStreamSpy).toHaveBeenCalledWith(uploadPayload.path)
		expect(downloadResponse.writeHead).toHaveBeenCalledWith(200, {
			"Content-Type": "text/plain",
			"Content-Length": 15,
			"Content-Disposition": `attachment; filename="hello.txt"; filename*=UTF-8''hello.txt`,
		})
		expect(await readFile(uploadPayload.path, "utf8")).toBe("hello from disk")
	})
})
