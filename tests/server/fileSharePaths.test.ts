import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { PassThrough, Readable, Writable } from "node:stream"
import { finished } from "node:stream/promises"
import type { IncomingMessage, ServerResponse } from "node:http"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	handleFileBrowse,
	handleFileDelete,
	handleFileDownload,
	handleFileEvents,
	handleFileList,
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

vi.mock("@/server/tokenStore.ts", () => ({
	isKnownToken: (token: string) => token === "paired-token",
}))

function request(url: string): IncomingMessage {
	const req = new EventEmitter() as EventEmitter & Partial<IncomingMessage>
	Object.assign(req, {
		url,
		headers: { host: "localhost" },
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req as IncomingMessage
}

function uploadRequest(
	name: string,
	content: string,
	mimeType = "text/plain",
	contentLength?: number,
	token?: string,
): IncomingMessage {
	const boundary = "rein-test-boundary"
	const body = [
		`--${boundary}`,
		`Content-Disposition: form-data; name="file"; filename="${name}"`,
		`Content-Type: ${mimeType}`,
		"",
		content,
		`--${boundary}--`,
		"",
	].join("\r\n")
	const headers: Record<string, string> = {
		host: "localhost",
		"content-type": `multipart/form-data; boundary=${boundary}`,
		...(contentLength === undefined
			? {}
			: { "content-length": String(contentLength) }),
	}
	if (token) headers.authorization = `Bearer ${token}`
	const req = Readable.from([Buffer.from(body)]) as Readable &
		Partial<IncomingMessage>
	Object.assign(req, {
		url: "/api/files/upload",
		headers,
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req as IncomingMessage
}

function streamingUploadRequest(token?: string): PassThrough & IncomingMessage {
	const req = new PassThrough() as PassThrough & Partial<IncomingMessage>
	const headers: Record<string, string> = {
		host: "localhost",
		"content-type": "multipart/form-data; boundary=rein-test-boundary",
	}
	if (token) headers.authorization = `Bearer ${token}`
	Object.assign(req, {
		url: "/api/files/upload",
		headers,
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req as PassThrough & IncomingMessage
}

function chunkedUploadRequest(
	chunks: Iterable<Buffer | string> | AsyncIterable<Buffer | string>,
): IncomingMessage {
	const req = Readable.from(chunks) as Readable & Partial<IncomingMessage>
	Object.assign(req, {
		url: "/api/files/upload",
		headers: {
			host: "localhost",
			"content-type": "multipart/form-data; boundary=rein-test-boundary",
		},
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req as IncomingMessage
}

function multipartPartHeader(extraHeaders = ""): Buffer {
	return Buffer.from(
		`--rein-test-boundary\r\nContent-Disposition: form-data; name="file"; filename="chunked.bin"\r\n${extraHeaders}\r\n`,
	)
}

class MemoryResponse extends Writable {
	statusCode = 0
	headersSent = false
	private readonly headers = new Map<string, string | number>()
	private readonly chunks: Buffer[] = []

	setHeader(name: string, value: string | number): this {
		this.headers.set(name.toLowerCase(), value)
		return this
	}

	getHeader(name: string): string | number | undefined {
		return this.headers.get(name.toLowerCase())
	}

	writeHead(status: number, headers?: Record<string, string | number>) {
		this.statusCode = status
		this.headersSent = true
		for (const [name, value] of Object.entries(headers ?? {})) {
			this.setHeader(name, value)
		}
		return this
	}

	get body(): Buffer {
		return Buffer.concat(this.chunks)
	}

	_write(
		chunk: Buffer | string,
		_encoding: BufferEncoding,
		callback: (error?: Error | null) => void,
	): void {
		this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
		callback()
	}
}

interface HandlerResponseDouble {
	statusCode: number
	headersSent: boolean
	setHeader(name: string, value: string | number): unknown
	writeHead(status: number, headers?: Record<string, string | number>): unknown
	write(chunk: string | Uint8Array): boolean
	end(chunk?: string | Uint8Array): unknown
	on(event: string, listener: (...args: never[]) => void): this
	destroy(error?: Error): this
}

// Keep the test double's supported Node response surface explicit at this boundary.
function asResponse(response: HandlerResponseDouble): ServerResponse {
	return response as unknown as ServerResponse
}

function responseJson(response: MemoryResponse): Record<string, unknown> {
	return JSON.parse(response.body.toString("utf8")) as Record<string, unknown>
}

function browseUrl(target: string): string {
	return `/api/files/browse?path=${encodeURIComponent(target)}`
}

function downloadUrl(target: string): string {
	return `/api/files/download?path=${encodeURIComponent(target)}`
}

async function download(target: string): Promise<MemoryResponse> {
	const response = new MemoryResponse()
	const complete = finished(response)
	await handleFileDownload(request(downloadUrl(target)), asResponse(response))
	await complete
	return response
}

async function downloadById(fileId: string): Promise<MemoryResponse> {
	const response = new MemoryResponse()
	const complete = finished(response)
	await handleFileDownload(
		request(`/api/files/download?fileId=${encodeURIComponent(fileId)}`),
		asResponse(response),
	)
	await complete
	return response
}

describe("file share filesystem path boundaries", () => {
	let tempDir: string
	let homeDir: string
	let uploadDir: string
	let outsideDir: string

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-file-share-"))
		homeDir = path.join(tempDir, "home")
		uploadDir = path.join(tempDir, "uploads")
		outsideDir = path.join(tempDir, "outside")
		fs.mkdirSync(homeDir)
		fs.mkdirSync(uploadDir)
		fs.mkdirSync(outsideDir)
		uploadDirectory.path = uploadDir
		vi.spyOn(os, "homedir").mockReturnValue(homeDir)
	})

	afterEach(() => {
		vi.restoreAllMocks()
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it("browses and downloads only files below the configured share directory", async () => {
		const nestedDir = path.join(uploadDir, "Documents")
		fs.mkdirSync(nestedDir)
		const sharedFile = path.join(nestedDir, "shared.txt")
		fs.writeFileSync(sharedFile, "shared content")
		const privateFile = path.join(homeDir, "credentials.txt")
		fs.writeFileSync(privateFile, "private content")

		const browseResponse = new MemoryResponse()
		await handleFileBrowse(
			request(browseUrl(nestedDir)),
			asResponse(browseResponse),
		)
		const body = responseJson(browseResponse)
		expect(browseResponse.statusCode).toBe(200)
		expect(body.currentPath).toBe(fs.realpathSync(nestedDir))
		expect(body.parentPath).toBe(fs.realpathSync(uploadDir))
		expect(body.items).toContainEqual(
			expect.objectContaining({
				name: "shared.txt",
				path: fs.realpathSync(sharedFile),
			}),
		)

		const sharedDownload = await download(sharedFile)
		expect(sharedDownload.statusCode).toBe(200)
		expect(sharedDownload.body.toString()).toBe("shared content")

		const privateDownload = await download(privateFile)
		expect(privateDownload.statusCode).toBe(403)
		expect(privateDownload.body.toString()).not.toContain("private content")
	})

	it("streams multipart bytes to a temporary file before the request ends", async () => {
		const boundary = "rein-test-boundary"
		const requestStream = streamingUploadRequest()
		const response = new MemoryResponse()
		const prefix = Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="streamed.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
		)
		const payload = Buffer.alloc(128 * 1024, 0x5a)
		const realOpen = fs.promises.open.bind(fs.promises)
		let temporaryPath = ""
		vi.spyOn(fs.promises, "open").mockImplementation(
			async (target, flags, mode) => {
				const handle = await realOpen(target, flags, mode)
				if (String(target).endsWith(".upload")) {
					temporaryPath = String(target)
				}
				return handle
			},
		)
		const upload = handleFileUpload(
			requestStream,
			asResponse(response),
			"test-client",
		)

		requestStream.write(prefix)
		requestStream.write(payload)
		await vi.waitFor(() => {
			expect(temporaryPath).not.toBe("")
			expect(fs.statSync(temporaryPath).size).toBeGreaterThan(0)
		})
		expect(response.statusCode).toBe(0)

		requestStream.end(Buffer.from(`\r\n--${boundary}--\r\n`))
		await upload
		expect(response.statusCode).toBe(200)
		const fileId = responseJson(response).fileId
		expect(typeof fileId).toBe("string")
		if (typeof fileId !== "string") return
		const downloaded = await downloadById(fileId)
		expect(downloaded.body).toEqual(payload)
	})

	it("handles split headers and delimiters and preserves boundary-like file bytes", async () => {
		const payload = Buffer.concat([
			Buffer.from("before\r\n--rein-test-boundaryXafter\0"),
			Buffer.from([0xff, 0x00, 0x41]),
		])
		const chunks = [
			Buffer.from("--rein-test-boundary\r\nContent-Dispos"),
			Buffer.from(
				'ition: form-data; name="file"; filename="split.bin"\r\nContent-Ty',
			),
			Buffer.from("pe: application/octet-stream\r\n\r\n"),
			payload.subarray(0, 7),
			payload.subarray(7, 29),
			payload.subarray(29),
			Buffer.from("\r\n--rein-test-boundary-"),
			Buffer.from("-\r\n"),
		]
		const response = new MemoryResponse()
		await handleFileUpload(
			chunkedUploadRequest(chunks),
			asResponse(response),
			"test-client",
		)

		expect(response.statusCode).toBe(200)
		const fileId = responseJson(response).fileId
		expect(typeof fileId).toBe("string")
		if (typeof fileId !== "string") return
		expect((await downloadById(fileId)).body).toEqual(payload)
	})

	it("preserves a closing-boundary prefix followed by ordinary file bytes", async () => {
		const payload = Buffer.from(
			"before\r\n--rein-test-boundary--ordinary bytes after",
		)
		const response = new MemoryResponse()
		await handleFileUpload(
			chunkedUploadRequest([
				multipartPartHeader(),
				payload.subarray(0, 31),
				payload.subarray(31),
				"\r\n--rein-test-boundary--\r\n",
			]),
			asResponse(response),
			"test-client",
		)

		expect(response.statusCode).toBe(200)
		const fileId = responseJson(response).fileId
		expect(typeof fileId).toBe("string")
		if (typeof fileId !== "string") return
		expect((await downloadById(fileId)).body).toEqual(payload)
	})

	it("uploads successfully when the closing delimiter is split across chunks", async () => {
		const payload = Buffer.from("closing delimiter split payload\0\xff")
		const response = new MemoryResponse()
		await handleFileUpload(
			chunkedUploadRequest([
				multipartPartHeader(),
				payload,
				Buffer.from("\r\n--rein-"),
				Buffer.from("test-"),
				Buffer.from("boundary"),
				Buffer.from("--"),
				Buffer.from("\r\n"),
			]),
			asResponse(response),
			"test-client",
		)

		expect(response.statusCode).toBe(200)
		const fileId = responseJson(response).fileId
		expect(typeof fileId).toBe("string")
		if (typeof fileId !== "string") return
		expect((await downloadById(fileId)).body).toEqual(payload)

		const uploadEntries = fs.readdirSync(uploadDir, { withFileTypes: true })
		expect(uploadEntries).toHaveLength(1)
		expect(uploadEntries[0].isDirectory()).toBe(true)
		const publishedEntries = fs.readdirSync(
			path.join(uploadDir, uploadEntries[0].name),
		)
		expect(publishedEntries).toEqual(["chunked.bin"])
	})

	it("enforces aggregate quota against existing persisted files", async () => {
		fs.writeFileSync(path.join(uploadDir, "persisted.bin"), Buffer.alloc(7))
		const response = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("over-quota.bin", "four"),
			asResponse(response),
			"test-client",
			{ maxAggregateBytes: 10 },
		)

		expect(response.statusCode).toBe(507)
		expect(responseJson(response).error).toBe(
			"Shared upload storage quota exceeded",
		)
		expect(fs.readdirSync(uploadDir)).toEqual(["persisted.bin"])
	})

	it("accounts chunked bytes and rejects a false small Content-Length", async () => {
		const chunkedResponse = new MemoryResponse()
		await handleFileUpload(
			chunkedUploadRequest([
				multipartPartHeader(),
				Buffer.from("four"),
				"\r\n--rein-test-boundary--\r\n",
			]),
			asResponse(chunkedResponse),
			"test-client",
			{ maxAggregateBytes: 4 },
		)
		expect(chunkedResponse.statusCode).toBe(200)

		const falseLengthResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("false-length.bin", "x", "text/plain", 1),
			asResponse(falseLengthResponse),
			"test-client",
			{ maxAggregateBytes: 4 },
		)
		expect(falseLengthResponse.statusCode).toBe(507)
		expect(fs.readdirSync(uploadDir)).toHaveLength(1)
		const publishedFiles = fs.readdirSync(
			path.join(uploadDir, fs.readdirSync(uploadDir)[0]),
		)
		expect(publishedFiles).toEqual(["chunked.bin"])
	})

	it("reserves aggregate capacity atomically across concurrent uploads", async () => {
		const firstRequest = streamingUploadRequest()
		const firstResponse = new MemoryResponse()
		const firstUpload = handleFileUpload(
			firstRequest,
			asResponse(firstResponse),
			"test-client",
			{ maxAggregateBytes: 10 },
		)
		firstRequest.write(multipartPartHeader())
		firstRequest.write("123456")
		await vi.waitFor(() => {
			const uploadDirNames = fs.readdirSync(uploadDir)
			expect(uploadDirNames).toHaveLength(1)
			const stagingDir = path.join(uploadDir, uploadDirNames[0])
			const stagingFiles = fs.readdirSync(stagingDir)
			expect(stagingFiles).toHaveLength(1)
			expect(fs.statSync(path.join(stagingDir, stagingFiles[0])).size).toBe(6)
		})

		const secondResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("second.bin", "12345"),
			asResponse(secondResponse),
			"test-client",
			{ maxAggregateBytes: 10 },
		)
		expect(secondResponse.statusCode).toBe(507)
		firstRequest.end("\r\n--rein-test-boundary--\r\n")
		await firstUpload
		expect(firstResponse.statusCode).toBe(200)
		expect(fs.readdirSync(uploadDir)).toHaveLength(1)
		expect(
			fs.readdirSync(path.join(uploadDir, fs.readdirSync(uploadDir)[0])),
		).toEqual(["chunked.bin"])
	})

	it("releases failed and disconnected upload reservations", async () => {
		const failedRequest = streamingUploadRequest()
		const failedResponse = new MemoryResponse()
		const failedUpload = handleFileUpload(
			failedRequest,
			asResponse(failedResponse),
			"test-client",
			{ maxAggregateBytes: 8 },
		)
		failedRequest.write(multipartPartHeader())
		failedRequest.write("12345678")
		await vi.waitFor(() => {
			const directories = fs.readdirSync(uploadDir)
			expect(directories).toHaveLength(1)
			const staged = path.join(uploadDir, directories[0])
			expect(fs.readdirSync(staged)).toHaveLength(1)
			expect(
				fs.statSync(path.join(staged, fs.readdirSync(staged)[0])).size,
			).toBe(8)
		})
		failedRequest.destroy()
		await failedUpload
		expect(fs.readdirSync(uploadDir)).toEqual([])

		const succeedingResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("after-disconnect.bin", "12345678"),
			asResponse(succeedingResponse),
			"test-client",
			{ maxAggregateBytes: 8 },
		)
		expect(succeedingResponse.statusCode).toBe(200)
	})

	it("keeps aggregate and per-file limits distinct and releases rejected bytes", async () => {
		const response = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("too-large.bin", "1234"),
			asResponse(response),
			"test-client",
			{ maxFileBytes: 3, maxAggregateBytes: 10 },
		)
		expect(response.statusCode).toBe(413)
		expect(fs.readdirSync(uploadDir)).toEqual([])

		const afterFailure = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("within-limit.bin", "1234567890"),
			asResponse(afterFailure),
			"test-client",
			{ maxFileBytes: 10, maxAggregateBytes: 10 },
		)
		expect(afterFailure.statusCode).toBe(200)
	})

	it("does not count symlink targets outside the configured root", async (context) => {
		fs.writeFileSync(
			path.join(outsideDir, "large-outside.bin"),
			Buffer.alloc(64),
		)
		try {
			fs.symlinkSync(
				path.join(outsideDir, "large-outside.bin"),
				path.join(uploadDir, "outside-link"),
			)
		} catch (error) {
			if (process.platform === "win32") context.skip()
			throw error
		}
		const response = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("inside.bin", "1234"),
			asResponse(response),
			"test-client",
			{ maxAggregateBytes: 4 },
		)
		expect(response.statusCode).toBe(200)
	})

	it("releases quota capacity when an uploaded file is deleted", async () => {
		const firstResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("replaceable.bin", "1234"),
			asResponse(firstResponse),
			"test-client",
			{ maxAggregateBytes: 4 },
		)
		const fileId = responseJson(firstResponse).fileId
		expect(typeof fileId).toBe("string")
		if (typeof fileId !== "string") return

		const deleteResponse = new MemoryResponse()
		await handleFileDelete(
			request(`/api/files?fileId=${encodeURIComponent(fileId)}`),
			asResponse(deleteResponse),
		)
		expect(deleteResponse.statusCode).toBe(200)

		const secondResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("replacement.bin", "5678"),
			asResponse(secondResponse),
			"test-client",
			{ maxAggregateBytes: 4 },
		)
		expect(secondResponse.statusCode).toBe(200)
	})

	it("accounts concurrent deletion before a held upload consumes freed quota", async () => {
		const persistedResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("delete-during-upload.bin", "123456"),
			asResponse(persistedResponse),
			"test-client",
			{ maxAggregateBytes: 10 },
		)
		const persistedFileId = responseJson(persistedResponse).fileId
		const persistedPath = responseJson(persistedResponse).path
		expect(typeof persistedFileId).toBe("string")
		expect(typeof persistedPath).toBe("string")
		if (
			typeof persistedFileId !== "string" ||
			typeof persistedPath !== "string"
		)
			return

		const uploadRequestStream = streamingUploadRequest()
		const uploadResponse = new MemoryResponse()
		const uploadTask = handleFileUpload(
			uploadRequestStream,
			asResponse(uploadResponse),
			"test-client",
			{ maxAggregateBytes: 10 },
		)
		uploadRequestStream.write(multipartPartHeader())
		uploadRequestStream.write("12")
		await vi.waitFor(() => {
			const uploadDirs = fs.readdirSync(uploadDir)
			const persistedDirectory = path.basename(path.dirname(persistedPath))
			const stagingDir = uploadDirs.find(
				(entry) => entry !== persistedDirectory,
			)
			expect(stagingDir).toBeDefined()
			if (!stagingDir) return
			const stagedFile = fs.readdirSync(path.join(uploadDir, stagingDir))[0]
			expect(stagedFile).toMatch(/\.upload$/)
			expect(
				fs.statSync(path.join(uploadDir, stagingDir, stagedFile)).size,
			).toBe(2)
		})

		const deleteResponse = new MemoryResponse()
		await handleFileDelete(
			request(`/api/files?fileId=${encodeURIComponent(persistedFileId)}`),
			asResponse(deleteResponse),
		)
		expect(deleteResponse.statusCode).toBe(200)
		expect(fs.existsSync(persistedPath)).toBe(false)

		uploadRequestStream.end("345678\r\n--rein-test-boundary--\r\n")
		await uploadTask
		expect(uploadResponse.statusCode).toBe(200)
		const uploadedFileId = responseJson(uploadResponse).fileId
		expect(typeof uploadedFileId).toBe("string")
		if (typeof uploadedFileId !== "string") return
		expect((await downloadById(uploadedFileId)).body.toString()).toBe(
			"12345678",
		)

		const uploadDirs = fs.readdirSync(uploadDir)
		expect(uploadDirs).toHaveLength(1)
		const publishedDir = path.join(uploadDir, uploadDirs[0])
		expect(fs.readdirSync(publishedDir)).toEqual(["chunked.bin"])
		expect(fs.statSync(path.join(publishedDir, "chunked.bin")).size).toBe(8)
		expect(
			fs.readdirSync(uploadDir).some((name) => name.endsWith(".upload")),
		).toBe(false)

		const cleanupResponse = new MemoryResponse()
		await handleFileDelete(
			request(`/api/files?fileId=${encodeURIComponent(uploadedFileId)}`),
			asResponse(cleanupResponse),
		)
		expect(cleanupResponse.statusCode).toBe(200)
		const reuseResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("full-capacity-after-delete.bin", "1234567890"),
			asResponse(reuseResponse),
			"test-client",
			{ maxAggregateBytes: 10 },
		)
		expect(reuseResponse.statusCode).toBe(200)
	})

	it("releases a partial reservation when a competing upload fills the remaining quota", async () => {
		const heldRequest = streamingUploadRequest()
		const heldResponse = new MemoryResponse()
		const heldUpload = handleFileUpload(
			heldRequest,
			asResponse(heldResponse),
			"test-client",
			{ maxAggregateBytes: 10 },
		)
		heldRequest.write(multipartPartHeader())
		heldRequest.write("123456")
		await vi.waitFor(() => {
			const uploadDirs = fs.readdirSync(uploadDir)
			expect(uploadDirs).toHaveLength(1)
			const stagingDir = path.join(uploadDir, uploadDirs[0])
			const stagedFile = fs.readdirSync(stagingDir)[0]
			expect(stagedFile).toMatch(/\.upload$/)
			expect(fs.statSync(path.join(stagingDir, stagedFile)).size).toBe(6)
		})

		const competingResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("competing.bin", "7890"),
			asResponse(competingResponse),
			"test-client",
			{ maxAggregateBytes: 10 },
		)
		expect(competingResponse.statusCode).toBe(200)
		const competingFileId = responseJson(competingResponse).fileId
		const competingPath = responseJson(competingResponse).path
		expect(typeof competingFileId).toBe("string")
		expect(typeof competingPath).toBe("string")
		if (
			typeof competingFileId !== "string" ||
			typeof competingPath !== "string"
		)
			return
		expect(fs.readFileSync(competingPath, "utf8")).toBe("7890")

		heldRequest.end("x\r\n--rein-test-boundary--\r\n")
		await heldUpload
		expect(heldResponse.statusCode).toBe(507)
		expect(responseJson(heldResponse).error).toBe(
			"Shared upload storage quota exceeded",
		)
		expect(fs.readFileSync(competingPath, "utf8")).toBe("7890")

		const slotProbes: Array<{
			request: PassThrough & IncomingMessage
			response: MemoryResponse
			task: Promise<void>
		}> = []
		for (let index = 0; index < 4; index += 1) {
			const requestStream = streamingUploadRequest()
			const response = new MemoryResponse()
			slotProbes.push({
				request: requestStream,
				response,
				task: handleFileUpload(
					requestStream,
					asResponse(response),
					"test-client",
					{ maxAggregateBytes: 10 },
				),
			})
		}
		expect(slotProbes.map(({ response }) => response.statusCode)).toEqual([
			0, 0, 0, 0,
		])
		const excessSlotRequest = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("slot-limit-probe.bin", "unused"),
			asResponse(excessSlotRequest),
			"test-client",
			{ maxAggregateBytes: 10 },
		)
		expect(excessSlotRequest.statusCode).toBe(429)
		for (const probe of slotProbes) probe.request.destroy()
		await Promise.all(slotProbes.map(({ task }) => task))

		const uploadDirs = fs.readdirSync(uploadDir)
		expect(uploadDirs).toHaveLength(1)
		expect(fs.readdirSync(path.join(uploadDir, uploadDirs[0]))).toEqual([
			"competing.bin",
		])

		const deleteResponse = new MemoryResponse()
		await handleFileDelete(
			request(`/api/files?fileId=${encodeURIComponent(competingFileId)}`),
			asResponse(deleteResponse),
		)
		expect(deleteResponse.statusCode).toBe(200)
		const subsequentResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("after-rejection.bin", "1234567890"),
			asResponse(subsequentResponse),
			"test-client",
			{ maxAggregateBytes: 10 },
		)
		expect(subsequentResponse.statusCode).toBe(200)
	})

	it("does not double-count reserved bytes after successful publication", async () => {
		const firstResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("first.bin", "1234"),
			asResponse(firstResponse),
			"test-client",
			{ maxAggregateBytes: 7 },
		)
		expect(firstResponse.statusCode).toBe(200)
		const nextResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("second.bin", "567"),
			asResponse(nextResponse),
			"test-client",
			{ maxAggregateBytes: 7 },
		)
		expect(nextResponse.statusCode).toBe(200)
	})

	it("rejects an oversized declared upload before creating staging files", async () => {
		const request = uploadRequest(
			"too-large.bin",
			"unused",
			"application/octet-stream",
			512 * 1024 * 1024 + 64 * 1024 + 1,
		)
		const response = new MemoryResponse()
		await handleFileUpload(request, asResponse(response), "test-client")

		expect(response.statusCode).toBe(413)
		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("cleans staging files after malformed multipart input", async () => {
		const requestStream = streamingUploadRequest()
		const response = new MemoryResponse()
		const upload = handleFileUpload(
			requestStream,
			asResponse(response),
			"test-client",
		)
		requestStream.end("not a multipart body")
		await upload

		expect(response.statusCode).toBe(400)
		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("rejects duplicate and oversized multipart headers without publishing files", async () => {
		const duplicateHeader = chunkedUploadRequest([
			multipartPartHeader(
				"Content-Type: text/plain\r\nContent-Type: text/html\r\n",
			),
			"body\r\n--rein-test-boundary--\r\n",
		])
		const duplicateResponse = new MemoryResponse()
		await handleFileUpload(
			duplicateHeader,
			asResponse(duplicateResponse),
			"test-client",
		)
		expect(duplicateResponse.statusCode).toBe(400)
		expect(fs.readdirSync(uploadDir)).toEqual([])

		const oversizedHeader = chunkedUploadRequest([
			Buffer.from(
				`--rein-test-boundary\r\nContent-Disposition: form-data; name="file"; filename="large.bin"\r\nX-Fill: ${"x".repeat(16 * 1024)}\r\n\r\nbody\r\n--rein-test-boundary--\r\n`,
			),
		])
		const oversizedResponse = new MemoryResponse()
		await handleFileUpload(
			oversizedHeader,
			asResponse(oversizedResponse),
			"test-client",
		)
		expect(oversizedResponse.statusCode).toBe(400)
		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("rejects missing closing boundaries and truncated requests", async () => {
		for (const request of [
			chunkedUploadRequest([multipartPartHeader(), "payload"]),
			chunkedUploadRequest(
				(async function* () {
					yield multipartPartHeader()
					yield "partial payload"
					throw new Error("connection reset")
				})(),
			),
		]) {
			const response = new MemoryResponse()
			await handleFileUpload(request, asResponse(response), "test-client")
			expect(response.statusCode).toBe(400)
			expect(fs.readdirSync(uploadDir)).toEqual([])
		}
	})

	it("rejects additional multipart parts and removes the partial upload", async () => {
		const request = chunkedUploadRequest([
			multipartPartHeader(),
			'first file\r\n--rein-test-boundary\r\nContent-Disposition: form-data; name="other"\r\n\r\nsecond part\r\n--rein-test-boundary--\r\n',
		])
		const response = new MemoryResponse()
		await handleFileUpload(request, asResponse(response), "test-client")

		expect(response.statusCode).toBe(400)
		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("stops an over-limit chunked upload immediately and releases its slot", async () => {
		const request = streamingUploadRequest()
		const response = new MemoryResponse()
		const upload = handleFileUpload(
			request,
			asResponse(response),
			"test-client",
			{ maxFileBytes: 8 },
		)
		request.write(multipartPartHeader())
		request.write(Buffer.from("more than eight bytes"))
		await upload

		expect(response.statusCode).toBe(413)
		expect(response.getHeader("connection")).toBe("close")
		expect(fs.readdirSync(uploadDir)).toEqual([])
		request.destroy()

		const nextResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("after-limit.txt", "ok"),
			asResponse(nextResponse),
			"test-client",
		)
		expect(nextResponse.statusCode).toBe(200)
	})

	it("releases the slot for malformed input even if the client keeps the body open", async () => {
		const malformed = streamingUploadRequest()
		const malformedResponse = new MemoryResponse()
		const failedUpload = handleFileUpload(
			malformed,
			asResponse(malformedResponse),
			"test-client",
		)
		malformed.write("not a multipart opening boundary")
		await failedUpload

		expect(malformedResponse.statusCode).toBe(400)
		expect(malformedResponse.getHeader("connection")).toBe("close")
		expect(fs.readdirSync(uploadDir)).toEqual([])
		malformed.destroy()

		const nextResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("after-malformed.txt", "ok"),
			asResponse(nextResponse),
			"test-client",
		)
		expect(nextResponse.statusCode).toBe(200)
	})

	it("preserves a pre-existing upload directory when mkdir reports EEXIST", async () => {
		let collisionPath = ""
		vi.spyOn(fs.promises, "mkdir").mockImplementation(
			async (target, options) => {
				collisionPath = String(target)
				fs.mkdirSync(collisionPath, options)
				fs.writeFileSync(path.join(collisionPath, "keep.txt"), "pre-existing")
				const collision = new Error("already exists") as NodeJS.ErrnoException
				collision.code = "EEXIST"
				throw collision
			},
		)
		const response = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("collision.txt", "payload"),
			asResponse(response),
			"test-client",
		)

		expect(response.statusCode).toBe(400)
		expect(fs.readFileSync(path.join(collisionPath, "keep.txt"), "utf8")).toBe(
			"pre-existing",
		)
	})

	it("enforces the global upload concurrency limit and releases slots", async () => {
		const held: Array<{
			request: PassThrough & IncomingMessage
			task: Promise<void>
		}> = []
		for (let index = 0; index < 4; index += 1) {
			const requestStream = streamingUploadRequest()
			held.push({
				request: requestStream,
				task: handleFileUpload(
					requestStream,
					asResponse(new MemoryResponse()),
					"test-client",
				),
			})
		}

		const rejected = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("excess.bin", "payload"),
			asResponse(rejected),
			"test-client",
		)
		expect(rejected.statusCode).toBe(429)
		expect(rejected.getHeader("retry-after")).toBe("1")

		for (const upload of held) upload.request.destroy()
		await Promise.all(held.map((upload) => upload.task))
		expect(fs.readdirSync(uploadDir)).toEqual([])

		const afterRelease = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("after-release.txt", "available"),
			asResponse(afterRelease),
			"test-client",
		)
		expect(afterRelease.statusCode).toBe(200)
	})

	it("enforces the per-token upload concurrency limit", async () => {
		const held: Array<{
			request: PassThrough & IncomingMessage
			task: Promise<void>
		}> = []
		for (let index = 0; index < 2; index += 1) {
			const requestStream = streamingUploadRequest("paired-token")
			held.push({
				request: requestStream,
				task: handleFileUpload(
					requestStream,
					asResponse(new MemoryResponse()),
					"test-client",
				),
			})
		}

		const rejected = new MemoryResponse()
		await handleFileUpload(
			uploadRequest(
				"same-client-excess.bin",
				"payload",
				"text/plain",
				undefined,
				"paired-token",
			),
			asResponse(rejected),
			"test-client",
		)
		expect(rejected.statusCode).toBe(429)

		for (const upload of held) upload.request.destroy()
		await Promise.all(held.map((upload) => upload.task))
		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("cleans the partial temporary file when the request disconnects", async () => {
		const boundary = "rein-test-boundary"
		const requestStream = streamingUploadRequest()
		const response = new MemoryResponse()
		const realOpen = fs.promises.open.bind(fs.promises)
		let temporaryPath = ""
		vi.spyOn(fs.promises, "open").mockImplementation(
			async (target, flags, mode) => {
				const handle = await realOpen(target, flags, mode)
				if (String(target).endsWith(".upload")) {
					temporaryPath = String(target)
				}
				return handle
			},
		)
		const upload = handleFileUpload(
			requestStream,
			asResponse(response),
			"test-client",
		)
		requestStream.write(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="partial.bin"\r\n\r\n`,
		)
		requestStream.write(Buffer.alloc(64 * 1024, 0x41))
		await vi.waitFor(() => {
			expect(temporaryPath).not.toBe("")
			expect(fs.statSync(temporaryPath).size).toBeGreaterThan(0)
		})
		response.destroy()
		requestStream.destroy()
		await upload

		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("uses a configured root symlink's canonical target as the explicit share root", async (context) => {
		const linkPath = path.join(tempDir, "shared-link")
		const targetFile = path.join(outsideDir, "explicit-target.txt")
		fs.writeFileSync(targetFile, "explicitly shared")
		try {
			fs.symlinkSync(outsideDir, linkPath, "dir")
		} catch (error) {
			if (process.platform === "win32") context.skip()
			throw error
		}
		uploadDirectory.path = linkPath

		const response = new MemoryResponse()
		await handleFileBrowse(request(browseUrl(linkPath)), asResponse(response))

		expect(response.statusCode).toBe(200)
		expect(responseJson(response).currentPath).toBe(fs.realpathSync(outsideDir))
		expect(responseJson(response).items).toContainEqual(
			expect.objectContaining({
				name: "explicit-target.txt",
				path: fs.realpathSync(targetFile),
			}),
		)
	})

	it("rejects outside browse paths without switching to another directory", async () => {
		fs.writeFileSync(path.join(outsideDir, "secret.txt"), "secret")
		fs.writeFileSync(path.join(uploadDir, "shared.txt"), "shared")
		const response = new MemoryResponse()

		await handleFileBrowse(request(browseUrl(outsideDir)), asResponse(response))

		const body = responseJson(response)
		expect(response.statusCode).toBe(403)
		expect(JSON.stringify(body)).not.toContain("secret.txt")
		expect(JSON.stringify(body)).not.toContain("shared.txt")
	})

	it("rejects sibling-prefix, absolute, and parent-traversal paths", async () => {
		const sibling = path.join(tempDir, "uploads-sibling")
		fs.mkdirSync(sibling)
		const secretPath = path.join(outsideDir, "secret.txt")
		fs.writeFileSync(secretPath, "secret")
		fs.writeFileSync(path.join(sibling, "secret.txt"), "sibling secret")
		for (const target of [
			secretPath,
			path.relative(process.cwd(), secretPath),
			`${uploadDir}/../outside/secret.txt`,
			path.join(sibling, "secret.txt"),
		]) {
			const response = await download(target)
			expect(response.statusCode).toBe(403)
			expect(response.body.toString()).not.toContain("secret")
		}
	})

	it.skipIf(process.platform === "win32")(
		"treats backslashes as filename characters on POSIX path containment checks",
		async () => {
			const backslashSibling = path.join(tempDir, "uploads\\sibling")
			fs.mkdirSync(backslashSibling)
			const secretPath = path.join(backslashSibling, "secret.txt")
			fs.writeFileSync(secretPath, "backslash sibling secret")

			const response = await download(secretPath)
			expect(response.statusCode).toBe(403)
			expect(response.body.toString()).not.toContain("backslash sibling secret")
		},
	)

	it.skipIf(process.platform !== "win32")(
		"handles Windows case differences and rejects drive and UNC escapes",
		async () => {
			const secretPath = path.join(outsideDir, "secret.txt")
			const shareFile = path.join(uploadDir, "visible.txt")
			fs.writeFileSync(secretPath, "secret")
			fs.writeFileSync(shareFile, "visible")

			const caseVariant = path.win32.join(
				uploadDir.toUpperCase(),
				"VISIBLE.TXT",
			)
			const alternateCaseExists = fs.existsSync(caseVariant)
			const caseResponse = await download(caseVariant)
			if (alternateCaseExists) {
				expect(caseResponse.statusCode).toBe(200)
				expect(caseResponse.body.toString()).toBe("visible")
			} else {
				expect([403, 404]).toContain(caseResponse.statusCode)
			}
			const caseOnlySibling = path.join(tempDir, "Uploads")
			try {
				fs.mkdirSync(caseOnlySibling)
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
			}
			if (fs.realpathSync(caseOnlySibling) !== fs.realpathSync(uploadDir)) {
				const siblingSecret = path.join(caseOnlySibling, "case-secret.txt")
				fs.writeFileSync(siblingSecret, "case sibling secret")
				const siblingResponse = await download(siblingSecret)
				expect(siblingResponse.statusCode).toBe(403)
				expect(siblingResponse.body.toString()).not.toContain(
					"case sibling secret",
				)
			}

			const outsideResponse = await download(secretPath)
			expect(outsideResponse.statusCode).toBe(403)
			expect(outsideResponse.body.toString()).not.toContain("secret")
			const uncPath = `\\\\server\\share\\secret.txt`
			const realpath = fs.promises.realpath.bind(fs.promises)
			let attemptedUncLookup = false
			vi.spyOn(fs.promises, "realpath").mockImplementation(
				(target, options) => {
					if (String(target) === uncPath) attemptedUncLookup = true
					return realpath(target, options)
				},
			)
			const uncResponse = await download(uncPath)
			expect(uncResponse.statusCode).toBe(403)
			expect(attemptedUncLookup).toBe(false)
		},
	)

	it("does not list or download symlinks that resolve outside the share root", async (context) => {
		const secretPath = path.join(outsideDir, "secret.txt")
		const externalFileLink = path.join(uploadDir, "external.txt")
		const externalDirLink = path.join(uploadDir, "external-dir")
		fs.writeFileSync(secretPath, "secret")
		try {
			fs.symlinkSync(secretPath, externalFileLink)
			fs.symlinkSync(outsideDir, externalDirLink, "dir")
		} catch (error) {
			if (process.platform === "win32") context.skip()
			throw error
		}

		const browseResponse = new MemoryResponse()
		await handleFileBrowse(
			request(browseUrl(uploadDir)),
			asResponse(browseResponse),
		)
		expect(responseJson(browseResponse).items).not.toContainEqual(
			expect.objectContaining({ name: "external.txt" }),
		)
		expect(responseJson(browseResponse).items).not.toContainEqual(
			expect.objectContaining({ name: "external-dir" }),
		)
		expect((await download(externalFileLink)).statusCode).toBe(403)
	})

	it("falls back to the filename MIME type for an invalid uploaded MIME value", async () => {
		const uploadResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("safe.json", "payload", "text/html<script>"),
			asResponse(uploadResponse),
			"test-client",
		)
		const fileId = responseJson(uploadResponse).fileId
		expect(typeof fileId).toBe("string")
		if (typeof fileId !== "string") return

		const downloadResponse = await downloadById(fileId)
		expect(downloadResponse.statusCode).toBe(200)
		expect(downloadResponse.getHeader("content-type")).toBe("application/json")
		expect(downloadResponse.getHeader("content-type")).not.toBe(
			"text/html<script>",
		)
		expect(downloadResponse.body.toString()).toBe("payload")
	})

	it("drops entry metadata if a file is swapped to an outside symlink during stat", async () => {
		const entryPath = path.join(uploadDir, "changing.txt")
		const secretPath = path.join(outsideDir, "changing.txt")
		fs.writeFileSync(entryPath, "in-root")
		fs.writeFileSync(secretPath, "outside-content-with-different-size")
		const canonicalEntryPath = fs.realpathSync(entryPath)
		const stat = fs.promises.stat.bind(fs.promises)
		let swapped = false
		let observedOutsideSubstitution = false
		vi.spyOn(fs.promises, "stat").mockImplementation(
			async (target, options) => {
				if (target === canonicalEntryPath && !swapped) {
					swapped = true
					fs.unlinkSync(entryPath)
					fs.symlinkSync(secretPath, entryPath)
					const outsideStat = await stat(target, options)
					observedOutsideSubstitution =
						outsideStat.size ===
						Buffer.byteLength("outside-content-with-different-size")
					fs.unlinkSync(entryPath)
					fs.writeFileSync(entryPath, "safe replacement")
					return outsideStat
				}
				return stat(target, options)
			},
		)

		const response = new MemoryResponse()
		await handleFileBrowse(request(browseUrl(uploadDir)), asResponse(response))

		expect(swapped).toBe(true)
		expect(observedOutsideSubstitution).toBe(true)
		expect(responseJson(response).items).not.toContainEqual(
			expect.objectContaining({ name: "changing.txt" }),
		)
	})

	it.skipIf(process.platform === "win32")(
		"fails the browse if the validated directory is replaced during readdir",
		async () => {
			const outsideEntry = path.join(outsideDir, "outside-only-name.txt")
			const movedUploadDir = path.join(tempDir, "uploads-original")
			const validatedUploadPath = fs.realpathSync(uploadDir)
			fs.writeFileSync(outsideEntry, "must not be listed")
			const readdir = fs.promises.readdir.bind(fs.promises)
			let injectedListing: string[] = []
			vi.spyOn(fs.promises, "readdir").mockImplementation(
				async (target, options) => {
					if (target === validatedUploadPath) {
						fs.renameSync(uploadDir, movedUploadDir)
						fs.symlinkSync(outsideDir, uploadDir, "dir")
					}
					const result = await readdir(target, options)
					if (target === validatedUploadPath && Array.isArray(result)) {
						injectedListing = result.map((entry) =>
							typeof entry === "string" ? entry : entry.name.toString(),
						)
					}
					return result
				},
			)
			const response = new MemoryResponse()

			await handleFileBrowse(
				request(browseUrl(uploadDir)),
				asResponse(response),
			)

			expect(response.statusCode).toBe(500)
			expect(injectedListing).toContain("outside-only-name.txt")
			expect(response.body.toString()).not.toContain("outside-only-name.txt")
			expect(response.body.toString()).not.toContain(tempDir)
		},
	)

	it("stores an upload separately without writing through a same-name symlink", async (context) => {
		const secretPath = path.join(outsideDir, "secret.txt")
		const symlinkPath = path.join(uploadDir, "incoming.txt")
		fs.writeFileSync(secretPath, "keep secret")
		try {
			fs.symlinkSync(secretPath, symlinkPath)
		} catch (error) {
			if (process.platform === "win32") context.skip()
			throw error
		}

		const response = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("incoming.txt", "uploaded safely"),
			asResponse(response),
			"test-client",
		)

		expect(response.statusCode).toBe(200)
		expect(fs.readFileSync(secretPath, "utf8")).toBe("keep secret")
		expect(fs.lstatSync(symlinkPath).isSymbolicLink()).toBe(true)
		const uploadedPath = responseJson(response).path
		expect(typeof uploadedPath).toBe("string")
		if (typeof uploadedPath !== "string") return
		expect(
			path.relative(fs.realpathSync(uploadDir), uploadedPath).startsWith(".."),
		).toBe(false)
		expect(fs.readFileSync(uploadedPath, "utf8")).toBe("uploaded safely")
	})

	it("does not return host paths when an upload fails", async () => {
		const rename = vi
			.spyOn(fs.promises, "rename")
			.mockRejectedValue(new Error("disk full"))
		const response = new MemoryResponse()

		await handleFileUpload(
			uploadRequest("occupied-name", "upload bytes"),
			asResponse(response),
			"test-client",
		)

		expect(response.statusCode).toBe(400)
		expect(responseJson(response).error).toBe("Failed to upload file")
		expect(response.body.toString()).not.toContain(tempDir)
		expect(rename).toHaveBeenCalledOnce()
		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("cleans up an uploaded file if the share root changes before registry publication", async () => {
		const realStat = fs.promises.stat.bind(fs.promises)
		vi.spyOn(fs.promises, "stat").mockImplementation(
			async (target, options) => {
				const stats = await realStat(target, options)
				if (
					typeof target === "string" &&
					path.basename(target) === "finalize-root-change.txt"
				) {
					uploadDirectory.path = outsideDir
				}
				return stats
			},
		)
		const response = new MemoryResponse()

		await handleFileUpload(
			uploadRequest("finalize-root-change.txt", "must be removed"),
			asResponse(response),
			"test-client",
		)

		expect(response.statusCode).toBe(409)
		expect(fs.readdirSync(uploadDir)).toEqual([])
	})

	it("checks retained device and inode for file-ID downloads and visibility", async () => {
		const uploadResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("replace-identity.txt", "original"),
			asResponse(uploadResponse),
			"test-client",
		)
		const { fileId, path: uploadedPath } = responseJson(uploadResponse)
		expect(typeof fileId).toBe("string")
		expect(typeof uploadedPath).toBe("string")
		if (typeof fileId !== "string" || typeof uploadedPath !== "string") return

		const displacedPath = `${uploadedPath}.displaced`
		fs.renameSync(uploadedPath, displacedPath)
		fs.writeFileSync(uploadedPath, "replacement")

		const listResponse = new MemoryResponse()
		await handleFileList(request("/api/files"), asResponse(listResponse))
		const files = responseJson(listResponse).files
		expect(Array.isArray(files)).toBe(true)
		if (!Array.isArray(files)) return
		expect(files).not.toContainEqual(expect.objectContaining({ id: fileId }))

		const retainedDownload = await downloadById(fileId)
		expect(retainedDownload.statusCode).toBe(404)
		const pathDownload = await download(uploadedPath)
		expect(pathDownload.statusCode).toBe(200)
		expect(pathDownload.body.toString()).toBe("replacement")
	})

	it("rejects symlink loops and does not expose paths in browse errors", async (context) => {
		const loopPath = path.join(uploadDir, "loop")
		try {
			fs.symlinkSync(loopPath, loopPath)
		} catch (error) {
			if (process.platform === "win32") context.skip()
			throw error
		}
		const response = await download(loopPath)
		expect(response.statusCode).toBe(404)
		expect(response.body.toString()).not.toContain(tempDir)
	})

	it("fails closed when the configured share root is not a directory", async () => {
		const fileInsteadOfDirectory = path.join(tempDir, "configured-share")
		fs.writeFileSync(fileInsteadOfDirectory, "not a directory")
		uploadDirectory.path = fileInsteadOfDirectory

		const browseResponse = new MemoryResponse()
		await handleFileBrowse(
			request(browseUrl(fileInsteadOfDirectory)),
			asResponse(browseResponse),
		)
		expect(browseResponse.statusCode).toBe(503)
		expect(browseResponse.body.toString()).not.toContain(tempDir)

		const downloadResponse = await download(fileInsteadOfDirectory)
		expect(downloadResponse.statusCode).toBe(503)
	})

	it("fails closed when the configured share root is missing", async () => {
		const missingDirectory = path.join(tempDir, "missing-share")
		uploadDirectory.path = missingDirectory
		const browseResponse = new MemoryResponse()

		await handleFileBrowse(
			request(browseUrl(missingDirectory)),
			asResponse(browseResponse),
		)

		expect(browseResponse.statusCode).toBe(503)
		expect(browseResponse.body.toString()).not.toContain(tempDir)
		expect(fs.existsSync(missingDirectory)).toBe(false)
	})

	it("does not switch roots when browsing the configured directory fails", async () => {
		const privateDefault = path.join(homeDir, "Downloads", "ReinShared")
		fs.mkdirSync(privateDefault, { recursive: true })
		fs.writeFileSync(path.join(privateDefault, "must-not-list.txt"), "private")
		const realReaddir = fs.promises.readdir.bind(fs.promises)
		const readdirTargets: string[] = []
		vi.spyOn(fs.promises, "readdir").mockImplementation(
			async (target, options) => {
				readdirTargets.push(String(target))
				if (target === fs.realpathSync(uploadDir)) {
					throw Object.assign(new Error("permission denied"), {
						code: "EACCES",
					})
				}
				return realReaddir(target, options)
			},
		)
		const response = new MemoryResponse()

		await handleFileBrowse(request(browseUrl(uploadDir)), asResponse(response))

		expect(response.statusCode).toBe(500)
		expect(responseJson(response).error).toBe("Failed to read shared directory")
		expect(response.body.toString()).not.toContain("must-not-list.txt")
		expect(readdirTargets).toEqual([fs.realpathSync(uploadDir)])
	})

	it("rejects downloading a directory", async () => {
		const directory = path.join(uploadDir, "nested")
		fs.mkdirSync(directory)
		const response = await download(directory)
		expect(response.statusCode).toBe(404)
		expect(responseJson(response).error).toBe("File not found")
	})

	it("invalidates retained upload IDs when the configured share root changes", async () => {
		const uploadResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("retained.txt", "retained bytes"),
			asResponse(uploadResponse),
			"test-client",
		)
		const fileId = responseJson(uploadResponse).fileId
		expect(typeof fileId).toBe("string")
		if (typeof fileId !== "string") return

		uploadDirectory.path = outsideDir
		const downloadResponse = await downloadById(fileId)
		expect(downloadResponse.statusCode).toBe(403)

		const listResponse = new MemoryResponse()
		await handleFileList(request("/api/files/list"), asResponse(listResponse))
		expect(responseJson(listResponse).files).toEqual([])

		const snapshotResponse = new MemoryResponse()
		await handleFileEvents(
			request("/api/files/events"),
			asResponse(snapshotResponse),
		)
		expect(snapshotResponse.body.toString()).toContain(
			'"type":"snapshot","files":[]',
		)
		snapshotResponse.emit("close")
	})

	it("deletes uploaded bytes with their retained file ID", async () => {
		const uploadResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("delete-me.txt", "delete these bytes"),
			asResponse(uploadResponse),
			"test-client",
		)
		const { fileId, path: uploadedPath } = responseJson(uploadResponse)
		expect(typeof fileId).toBe("string")
		expect(typeof uploadedPath).toBe("string")
		if (typeof fileId !== "string" || typeof uploadedPath !== "string") return

		const deleteResponse = new MemoryResponse()
		await handleFileDelete(
			request(`/api/files?fileId=${encodeURIComponent(fileId)}`),
			asResponse(deleteResponse),
		)
		expect(deleteResponse.statusCode).toBe(200)
		expect(fs.existsSync(uploadedPath)).toBe(false)
		expect((await download(uploadedPath)).statusCode).toBe(404)
	})

	it("does not delete a retained upload after its root is no longer shared", async () => {
		const uploadResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("no-longer-shared.txt", "keep old-root bytes"),
			asResponse(uploadResponse),
			"test-client",
		)
		const { fileId, path: uploadedPath } = responseJson(uploadResponse)
		if (typeof fileId !== "string" || typeof uploadedPath !== "string") return

		uploadDirectory.path = outsideDir
		const deleteResponse = new MemoryResponse()
		await handleFileDelete(
			request(`/api/files?fileId=${encodeURIComponent(fileId)}`),
			asResponse(deleteResponse),
		)

		expect(deleteResponse.statusCode).toBe(200)
		expect(fs.existsSync(uploadedPath)).toBe(true)
	})

	it("streams the already validated file descriptor", async () => {
		const filePath = path.join(uploadDir, "stable.txt")
		fs.writeFileSync(filePath, "descriptor content")
		const realOpen = fs.promises.open.bind(fs.promises)
		let openFlags: number | string | undefined
		const handleStreams: Readable[] = []
		const openFile = vi
			.spyOn(fs.promises, "open")
			.mockImplementation(async (target, flags, mode) => {
				openFlags = flags
				const handle = await realOpen(target, flags, mode)
				const createHandleStream = handle.createReadStream.bind(handle)
				vi.spyOn(handle, "createReadStream").mockImplementation((options) => {
					const stream = createHandleStream(options)
					handleStreams.push(stream)
					return stream
				})
				return handle
			})
		const pathStream = vi.spyOn(fs, "createReadStream")
		const response = await download(filePath)

		expect(response.statusCode).toBe(200)
		expect(response.body.toString()).toBe("descriptor content")
		expect(openFile).toHaveBeenCalledWith(
			fs.realpathSync(filePath),
			expect.any(Number),
		)
		expect(handleStreams).toHaveLength(1)
		expect(pathStream).not.toHaveBeenCalled()
		if (process.platform !== "win32") {
			expect(typeof openFlags).toBe("number")
			if (typeof openFlags !== "number") return
			expect(openFlags & fs.constants.O_NONBLOCK).toBe(fs.constants.O_NONBLOCK)
			expect(openFlags & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW)
		}
	})

	it("rechecks the configured root after opening a path download", async () => {
		const filePath = path.join(uploadDir, "root-change.txt")
		fs.writeFileSync(filePath, "must not stream")
		const realOpen = fs.promises.open.bind(fs.promises)
		vi.spyOn(fs.promises, "open").mockImplementation(
			async (target, flags, mode) => {
				const handle = await realOpen(target, flags, mode)
				uploadDirectory.path = outsideDir
				return handle
			},
		)
		const response = new MemoryResponse()
		const complete = finished(response)
		await handleFileDownload(
			request(downloadUrl(filePath)),
			asResponse(response),
		)
		await complete

		expect(response.statusCode).toBe(403)
		expect(response.body.toString()).not.toContain("must not stream")
	})

	it("closes an opened descriptor when the client disconnects during setup", async () => {
		const filePath = path.join(uploadDir, "disconnect.txt")
		fs.writeFileSync(filePath, "do not send")
		const realOpen = fs.promises.open.bind(fs.promises)
		let closeCalled = false
		const response = new MemoryResponse()
		vi.spyOn(fs.promises, "open").mockImplementation(
			async (target, flags, mode) => {
				const handle = await realOpen(target, flags, mode)
				const close = handle.close.bind(handle)
				vi.spyOn(handle, "close").mockImplementation(async () => {
					closeCalled = true
					return close()
				})
				response.emit("close")
				return handle
			},
		)

		await handleFileDownload(
			request(downloadUrl(filePath)),
			asResponse(response),
		)

		expect(closeCalled).toBe(true)
		expect(response.body.toString()).not.toContain("do not send")
	})

	it.skipIf(process.platform === "win32")(
		"rejects a FIFO promptly without blocking the server event loop",
		async (context) => {
			const dataDir = path.join(tempDir, "fifo-config")
			fs.mkdirSync(dataDir)
			const fifoPath = path.join(uploadDir, "waiting-pipe")
			const mkfifo = spawnSync("mkfifo", [fifoPath], { stdio: "ignore" })
			if (mkfifo.error || mkfifo.status !== 0) {
				context.skip()
				return
			}
			fs.writeFileSync(
				path.join(dataDir, "server-config.json"),
				JSON.stringify({ uploadDir }),
			)

			const child = spawn(
				process.execPath,
				[
					"--import",
					"tsx",
					path.resolve("tests/server/fixtures/fileShareFifoChild.mjs"),
				],
				{
					env: {
						...process.env,
						HOME: path.join(tempDir, "fifo-home"),
						REIN_FIFO_CONFIG_DIR: dataDir,
						REIN_FIFO_PATH: fifoPath,
					},
					stdio: ["ignore", "pipe", "ignore"],
				},
			)
			try {
				const messages = await new Promise<Array<Record<string, unknown>>>(
					(resolve, reject) => {
						const received: Array<Record<string, unknown>> = []
						let stdoutBuffer = ""
						let requestTimeout: ReturnType<typeof setTimeout> | undefined
						const startupTimeout = setTimeout(
							() => reject(new Error("FIFO worker did not become ready")),
							4000,
						)
						child.stdout?.on("data", (chunk: Buffer) => {
							stdoutBuffer += chunk.toString()
							const lines = stdoutBuffer.split("\n")
							stdoutBuffer = lines.pop() ?? ""
							for (const line of lines) {
								if (!line) continue
								const message = JSON.parse(line) as Record<string, unknown>
								received.push(message)
								if (message.type === "ready") {
									clearTimeout(startupTimeout)
									requestTimeout = setTimeout(
										() =>
											reject(
												new Error("FIFO download request blocked the worker"),
											),
										1500,
									)
								}
							}
							if (
								received.some((item) => item.type === "response") &&
								received.some((item) => item.type === "event-loop-responsive")
							) {
								clearTimeout(startupTimeout)
								if (requestTimeout) clearTimeout(requestTimeout)
								resolve(received)
							}
						})
						child.once("error", (error) => {
							clearTimeout(startupTimeout)
							if (requestTimeout) clearTimeout(requestTimeout)
							reject(error)
						})
						child.once("close", (code) => {
							clearTimeout(startupTimeout)
							if (requestTimeout) clearTimeout(requestTimeout)
							reject(new Error(`FIFO child closed early (${code})`))
						})
					},
				)
				expect(messages).toContainEqual({ type: "response", statusCode: 404 })
				expect(messages).toContainEqual({ type: "event-loop-responsive" })
			} finally {
				if (child.exitCode === null && child.signalCode === null) {
					child.kill("SIGKILL")
					await new Promise((resolve) => child.once("close", resolve))
				}
			}
		},
		7000,
	)
})
