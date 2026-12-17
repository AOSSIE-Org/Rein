import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable, Writable } from "node:stream"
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

class FakeResponse extends Writable {
	statusCode = 0
	headers: Record<string, unknown> = {}
	chunks: Buffer[] = []

	get body(): string {
		return Buffer.concat(this.chunks).toString("utf-8")
	}

	writeHead(status: number, headers: Record<string, unknown> = {}): this {
		this.statusCode = status
		this.headers = headers
		return this
	}

	override _write(
		chunk: Buffer | string,
		encoding: BufferEncoding,
		callback: (error?: Error | null) => void,
	): void {
		this.chunks.push(
			Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding),
		)
		callback()
	}

	override end(
		chunk?: Buffer | string | (() => void),
		encoding?: BufferEncoding | (() => void),
		cb?: () => void,
	): this {
		if (typeof chunk === "function") {
			return super.end(chunk)
		}
		if (chunk !== undefined) {
			this.chunks.push(
				Buffer.isBuffer(chunk)
					? chunk
					: Buffer.from(
							chunk,
							typeof encoding === "string" ? encoding : "utf-8",
						),
			)
		}
		return super.end(typeof encoding === "function" ? encoding : cb)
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
	const boundary = "X-TEST-BOUNDARY"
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

function waitForFinish(res: FakeResponse): Promise<void> {
	if (res.writableFinished) return Promise.resolve()
	return new Promise((resolve, reject) => {
		res.once("finish", resolve)
		res.once("error", reject)
	})
}

describe("file-share HTTP handlers", () => {
	let tmpBase = ""
	let uploadDir = ""
	let outsideDir = ""
	let siblingDir = ""
	let outsideSecret = ""
	let siblingSecret = ""
	let insideFile = ""
	let nestedFile = ""
	let symlinkFile = ""
	let symlinkDir = ""
	let symlinkSupported = false

	beforeAll(() => {
		tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "rein-fileshare-test-"))
		uploadDir = path.join(tmpBase, "uploads")
		outsideDir = path.join(tmpBase, "outside")
		siblingDir = path.join(tmpBase, "uploads-evil")
		const nestedDir = path.join(uploadDir, "nested")

		fs.mkdirSync(nestedDir, { recursive: true })
		fs.mkdirSync(outsideDir, { recursive: true })
		fs.mkdirSync(siblingDir, { recursive: true })

		outsideSecret = path.join(outsideDir, "secret.txt")
		siblingSecret = path.join(siblingDir, "secret.txt")
		insideFile = path.join(uploadDir, "hello.txt")
		nestedFile = path.join(nestedDir, "nested.txt")

		fs.writeFileSync(outsideSecret, "OUTSIDE-SECRET", "utf-8")
		fs.writeFileSync(siblingSecret, "SIBLING-SECRET", "utf-8")
		fs.writeFileSync(insideFile, "hello-ok", "utf-8")
		fs.writeFileSync(nestedFile, "nested-ok", "utf-8")

		symlinkFile = path.join(uploadDir, "evil-link.txt")
		symlinkDir = path.join(uploadDir, "evil-dir-link")
		try {
			fs.symlinkSync(outsideSecret, symlinkFile, "file")
			fs.symlinkSync(outsideDir, symlinkDir, "dir")
			symlinkSupported = true
		} catch {
			symlinkSupported = false
		}

		currentUploadDir = uploadDir
	})

	afterAll(() => {
		if (tmpBase) {
			fs.rmSync(tmpBase, { recursive: true, force: true })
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

	describe("handleFileDownload path containment", () => {
		it("rejects relative traversal outside uploadDir with 403", async () => {
			const res = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest(
					`/api/files/download?path=${encodeURIComponent("../outside/secret.txt")}`,
				),
				res as unknown as ServerResponse,
			)
			await waitForFinish(res)

			expect(res.statusCode).toBe(403)
			expect(res.body).not.toContain("OUTSIDE-SECRET")
		})

		it("rejects absolute paths outside uploadDir with 403", async () => {
			const res = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest(
					`/api/files/download?path=${encodeURIComponent(outsideSecret)}`,
				),
				res as unknown as ServerResponse,
			)
			await waitForFinish(res)

			expect(res.statusCode).toBe(403)
			expect(res.body).not.toContain("OUTSIDE-SECRET")
		})

		it("rejects sibling-prefix directory escapes with 403", async () => {
			const res = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest(
					`/api/files/download?path=${encodeURIComponent(siblingSecret)}`,
				),
				res as unknown as ServerResponse,
			)
			await waitForFinish(res)

			expect(res.statusCode).toBe(403)
			expect(res.body).not.toContain("SIBLING-SECRET")
		})

		it("rejects symlinks inside uploadDir pointing outside with 403", async (ctx) => {
			if (!symlinkSupported) {
				ctx.skip("Symlink creation requires elevated privileges on this host")
			}
			const res = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest(
					`/api/files/download?path=${encodeURIComponent(symlinkFile)}`,
				),
				res as unknown as ServerResponse,
			)
			await waitForFinish(res)

			expect(res.statusCode).toBe(403)
			expect(res.body).not.toContain("OUTSIDE-SECRET")
		})

		it.each([
			"C:\\Windows\\win.ini",
			"\\\\host\\share\\secret.txt",
			"..\\..\\outside\\secret.txt",
		])(
			"rejects Windows-style traversal input %s without leaking file contents",
			async (candidate) => {
				const res = new FakeResponse()
				handleFileDownload(
					makeLoopbackRequest(
						`/api/files/download?path=${encodeURIComponent(candidate)}`,
					),
					res as unknown as ServerResponse,
				)
				await waitForFinish(res)

				expect([403, 404]).toContain(res.statusCode)
				expect(res.body).not.toContain("OUTSIDE-SECRET")
				expect(res.body).not.toContain("[fonts]")
			},
		)

		it("rejects null bytes and empty path safely with 400 or 403", async () => {
			const nullRes = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest(
					`/api/files/download?path=${encodeURIComponent("hello.txt\0.png")}`,
				),
				nullRes as unknown as ServerResponse,
			)
			await waitForFinish(nullRes)
			expect([400, 403]).toContain(nullRes.statusCode)

			const emptyRes = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest("/api/files/download?path="),
				emptyRes as unknown as ServerResponse,
			)
			await waitForFinish(emptyRes)
			expect([400, 403]).toContain(emptyRes.statusCode)
		})

		it("streams legitimate files inside uploadDir and subfolders with 200", async () => {
			const resRoot = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest(
					`/api/files/download?path=${encodeURIComponent(insideFile)}`,
				),
				resRoot as unknown as ServerResponse,
			)
			await waitForFinish(resRoot)
			expect(resRoot.statusCode).toBe(200)
			expect(resRoot.body).toBe("hello-ok")

			const resNested = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest(
					`/api/files/download?path=${encodeURIComponent("nested/nested.txt")}`,
				),
				resNested as unknown as ServerResponse,
			)
			await waitForFinish(resNested)
			expect(resNested.statusCode).toBe(200)
			expect(resNested.body).toBe("nested-ok")
		})

		it("preserves the ?fileId= download flow", async () => {
			const uploadRes = new FakeResponse()
			await handleFileUpload(
				makeMultipartUpload("by-id.txt", "fileid-ok"),
				uploadRes as unknown as ServerResponse,
				"phone",
			)
			expect(uploadRes.statusCode).toBe(200)
			const { fileId } = JSON.parse(uploadRes.body) as { fileId: string }

			const dlRes = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest(`/api/files/download?fileId=${fileId}`),
				dlRes as unknown as ServerResponse,
			)
			await waitForFinish(dlRes)
			expect(dlRes.statusCode).toBe(200)
			expect(dlRes.body).toBe("fileid-ok")
		})

		it("returns 404 for nonexistent file inside uploadDir", async () => {
			const res = new FakeResponse()
			handleFileDownload(
				makeLoopbackRequest(
					`/api/files/download?path=${encodeURIComponent("missing.txt")}`,
				),
				res as unknown as ServerResponse,
			)
			await waitForFinish(res)

			expect(res.statusCode).toBe(404)
			expect(JSON.parse(res.body)).toEqual({ error: "File not found" })
		})
	})

	describe("handleFileBrowse path containment", () => {
		it("rejects relative, absolute, and sibling-prefix paths outside uploadDir with 403", async () => {
			for (const candidate of ["../outside", outsideDir, siblingDir]) {
				const res = new FakeResponse()
				await handleFileBrowse(
					makeLoopbackRequest(
						`/api/files/browse?path=${encodeURIComponent(candidate)}`,
					),
					res as unknown as ServerResponse,
				)
				expect(res.statusCode).toBe(403)
				expect(res.body).not.toContain("secret.txt")
			}
		})

		it("rejects symlink directories pointing outside uploadDir with 403", async (ctx) => {
			if (!symlinkSupported) {
				ctx.skip("Symlink creation requires elevated privileges on this host")
			}
			const res = new FakeResponse()
			await handleFileBrowse(
				makeLoopbackRequest(
					`/api/files/browse?path=${encodeURIComponent(symlinkDir)}`,
				),
				res as unknown as ServerResponse,
			)
			expect(res.statusCode).toBe(403)
			expect(res.body).not.toContain("secret.txt")
		})

		it("lists uploadDir and subfolders when path is inside uploadDir", async () => {
			const realUploadDir = fs.realpathSync(uploadDir)

			const rootRes = new FakeResponse()
			await handleFileBrowse(
				makeLoopbackRequest("/api/files/browse"),
				rootRes as unknown as ServerResponse,
			)
			expect(rootRes.statusCode).toBe(200)
			const rootJson = JSON.parse(rootRes.body) as {
				parentPath: string | null
				items: Array<{ name: string }>
			}
			expect(rootJson.parentPath).toBeNull()
			expect(rootJson.items.map((i) => i.name)).toContain("hello.txt")

			const subRes = new FakeResponse()
			await handleFileBrowse(
				makeLoopbackRequest(
					`/api/files/browse?path=${encodeURIComponent("nested")}`,
				),
				subRes as unknown as ServerResponse,
			)
			expect(subRes.statusCode).toBe(200)
			const subJson = JSON.parse(subRes.body) as {
				parentPath: string | null
				items: Array<{ name: string }>
			}
			expect(subJson.parentPath).toBe(realUploadDir)
			expect(subJson.items.map((i) => i.name)).toContain("nested.txt")
		})

		it("returns 404 when browsing a nonexistent path inside uploadDir", async () => {
			const res = new FakeResponse()
			await handleFileBrowse(
				makeLoopbackRequest(
					`/api/files/browse?path=${encodeURIComponent("missing-dir")}`,
				),
				res as unknown as ServerResponse,
			)
			expect(res.statusCode).toBe(404)
		})

		it("accepts files and directories when uploadDir is configured via a symlinked alias root", async (ctx) => {
			if (!symlinkSupported) {
				ctx.skip("Symlink creation requires elevated privileges on this host")
			}
			const aliasRoot = path.join(tmpBase, "alias-uploads")
			fs.symlinkSync(uploadDir, aliasRoot, "dir")
			const prevUploadDir = currentUploadDir
			currentUploadDir = aliasRoot
			try {
				const aliasFile = path.join(aliasRoot, "hello.txt")
				const dlRes = new FakeResponse()
				handleFileDownload(
					makeLoopbackRequest(
						`/api/files/download?path=${encodeURIComponent(aliasFile)}`,
					),
					dlRes as unknown as ServerResponse,
				)
				await waitForFinish(dlRes)
				expect(dlRes.statusCode).toBe(200)
				expect(dlRes.body).toBe("hello-ok")

				const browseRes = new FakeResponse()
				await handleFileBrowse(
					makeLoopbackRequest(
						`/api/files/browse?path=${encodeURIComponent(aliasRoot)}`,
					),
					browseRes as unknown as ServerResponse,
				)
				expect(browseRes.statusCode).toBe(200)
				const browseJson = JSON.parse(browseRes.body) as {
					parentPath: string | null
					items: Array<{ name: string }>
				}
				expect(browseJson.parentPath).toBeNull()
				expect(browseJson.items.map((i) => i.name)).toContain("hello.txt")
			} finally {
				currentUploadDir = prevUploadDir
			}
		})
	})
})
