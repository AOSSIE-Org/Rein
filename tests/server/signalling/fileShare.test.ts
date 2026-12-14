import { IncomingMessage, type ServerResponse } from "node:http"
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

function createResponse(): ServerResponse & PassThrough {
	const res = new PassThrough() as ServerResponse & PassThrough
	res.writeHead = vi.fn()
	return res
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
		const uploadResponse = createResponse()
		const uploadEnd = vi.spyOn(uploadResponse, "end")

		await handleFileUpload(
			createRequest(
				"/api/files/upload",
				body,
				`multipart/form-data; boundary=${boundary}`,
			),
			uploadResponse,
			"host",
		)

		const uploadPayload = JSON.parse(String(uploadEnd.mock.calls[0]?.[0])) as {
			fileId: string
		}
		const downloadResponse = createResponse()
		const chunks: Buffer[] = []
		downloadResponse.on("data", (chunk: Buffer) => chunks.push(chunk))

		const downloadRequest = createRequest(
			`/api/files/download?fileId=${uploadPayload.fileId}`,
		)
		handleFileDownload(downloadRequest, downloadResponse)
		await new Promise<void>((resolve) => downloadResponse.on("end", resolve))

		expect(Buffer.concat(chunks).toString()).toBe("hello from disk")
		expect(downloadResponse.writeHead).toHaveBeenCalledWith(200, {
			"Content-Type": "text/plain",
			"Content-Length": 15,
			"Content-Disposition": 'attachment; filename="hello.txt"',
		})
		expect(
			await readFile(path.join(testState.uploadDir, "hello.txt"), "utf8"),
		).toBe("hello from disk")
	})
})
