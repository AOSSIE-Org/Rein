import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { Readable, Writable } from "node:stream"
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
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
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
	const req = Readable.from([Buffer.from(body)]) as Readable &
		Partial<IncomingMessage>
	Object.assign(req, {
		url: "/api/files/upload",
		headers: {
			host: "localhost",
			"content-type": `multipart/form-data; boundary=${boundary}`,
		},
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req as IncomingMessage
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

	it("rejects unsafe uploaded MIME types before they reach response headers", async () => {
		const uploadResponse = new MemoryResponse()
		await handleFileUpload(
			uploadRequest("safe.txt", "payload", "text/plain\r\nX-Injected: yes"),
			asResponse(uploadResponse),
			"test-client",
		)
		const fileId = responseJson(uploadResponse).fileId
		expect(typeof fileId).toBe("string")
		if (typeof fileId !== "string") return

		const downloadResponse = await downloadById(fileId)
		expect(downloadResponse.statusCode).toBe(200)
		expect(downloadResponse.getHeader("content-type")).toBe("text/plain")
		expect(downloadResponse.getHeader("x-injected")).toBeUndefined()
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
