import { IncomingMessage, ServerResponse } from "node:http"
import fs from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Socket } from "node:net"
import { PassThrough } from "node:stream"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
	handleFileDownload,
	handleFileUpload,
} from "@/server/signalling/handlers/fileShare.ts"

const testState = vi.hoisted(() => ({ uploadDir: "" }))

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

function createResponse(req: IncomingMessage): {
	response: ServerResponse
	socket: PassThrough
} {
	const socket = new PassThrough()
	const response = new ServerResponse(req)
	// ServerResponse requires a Socket, while PassThrough provides the in-memory
	// writable side needed to inspect the HTTP response in this test.
	response.assignSocket(socket as never)
	vi.spyOn(response, "writeHead")
	return { response, socket }
}

afterEach(async () => {
	if (testState.uploadDir)
		await rm(testState.uploadDir, { recursive: true, force: true })
	testState.uploadDir = ""
})

describe("file sharing", () => {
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
		const chunks: Buffer[] = []
		downloadSocket.socket.on("data", (chunk: Buffer) => chunks.push(chunk))
		const createReadStreamSpy = vi.spyOn(fs, "createReadStream")
		handleFileDownload(downloadRequest, downloadResponse)
		await new Promise<void>((resolve) =>
			downloadResponse.once("finish", resolve),
		)

		const rawResponse = Buffer.concat(chunks)
		const bodyStart = rawResponse.indexOf(Buffer.from("\r\n\r\n")) + 4
		expect(rawResponse.subarray(bodyStart).toString()).toBe("hello from disk")
		expect(createReadStreamSpy).toHaveBeenCalledWith(uploadPayload.path)
		expect(downloadResponse.writeHead).toHaveBeenCalledWith(200, {
			"Content-Type": "text/plain",
			"Content-Length": 15,
			"Content-Disposition": 'attachment; filename="hello.txt"',
		})
		expect(await readFile(uploadPayload.path, "utf8")).toBe("hello from disk")
	})
})
