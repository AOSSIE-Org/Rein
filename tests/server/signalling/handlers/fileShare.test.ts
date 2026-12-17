import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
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

function sendHttpRequest(
	handler: (
		req: http.IncomingMessage,
		res: http.ServerResponse,
	) => void | Promise<void>,
	options: {
		method?: string
		path: string
		headers?: Record<string, string>
		body?: Buffer
	},
): Promise<{ statusCode: number; body: string }> {
	return new Promise((resolve, reject) => {
		const server = http.createServer((req, res) => {
			Promise.resolve(handler(req, res)).catch(reject)
		})
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address()
			if (!addr || typeof addr === "string") {
				server.close()
				reject(new Error("Unexpected server address"))
				return
			}
			const req = http.request(
				{
					host: "127.0.0.1",
					port: addr.port,
					method: options.method ?? "GET",
					path: options.path,
					headers: options.headers,
				},
				(res) => {
					const chunks: Buffer[] = []
					res.on("data", (chunk: Buffer) => chunks.push(chunk))
					res.on("end", () => {
						server.close()
						resolve({
							statusCode: res.statusCode ?? 0,
							body: Buffer.concat(chunks).toString("utf-8"),
						})
					})
				},
			)
			req.on("error", (err) => {
				server.close()
				reject(err)
			})
			if (options.body) req.write(options.body)
			req.end()
		})
	})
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
		const socket = new http.IncomingMessage(
			new (await import("node:net")).Socket(),
		)
		socket.url = "http://["
		socket.headers = { host: "[" }
		Object.defineProperty(socket.socket, "remoteAddress", {
			value: "127.0.0.1",
			configurable: true,
		})
		const res = new http.ServerResponse(socket)
		let capturedBody = ""
		const origEnd = res.end.bind(res)
		res.end = ((chunk?: unknown) => {
			if (typeof chunk === "string") capturedBody = chunk
			return origEnd()
		}) as typeof res.end

		await expect(
			Promise.resolve().then(() => handler(socket, res)),
		).resolves.toBeUndefined()

		expect(res.statusCode).toBe(400)
		expect(JSON.parse(capturedBody)).toEqual({
			error: "Invalid request URL",
		})
	})

	it("removes the uploaded file and its UUID folder from disk on DELETE", async () => {
		const boundary = "X-DELETE-TEST"
		const body = Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cleanup.txt"\r\nContent-Type: text/plain\r\n\r\ndelete-me\r\n--${boundary}--\r\n`,
		)
		const upRes = await sendHttpRequest(
			(req, res) => handleFileUpload(req, res, "phone"),
			{
				method: "POST",
				path: "/api/files/upload",
				headers: {
					"content-type": `multipart/form-data; boundary=${boundary}`,
					"content-length": String(body.length),
				},
				body,
			},
		)
		expect(upRes.statusCode).toBe(200)
		const { fileId, path: diskPath } = JSON.parse(upRes.body) as {
			fileId: string
			path: string
		}
		const uuidDir = path.dirname(diskPath)
		expect(fs.existsSync(diskPath)).toBe(true)
		expect(fs.existsSync(uuidDir)).toBe(true)

		const delRes = await sendHttpRequest(handleFileDelete, {
			method: "DELETE",
			path: `/api/files?fileId=${fileId}`,
		})
		expect(delRes.statusCode).toBe(200)
		expect(JSON.parse(delRes.body)).toEqual({ ok: true })
		expect(fs.existsSync(diskPath)).toBe(false)
		expect(fs.existsSync(uuidDir)).toBe(false)
	})

	it("returns 200 when deleting a tracked file whose disk copy is already missing", async () => {
		const boundary = "X-DELETE-TEST"
		const body = Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="already-gone.txt"\r\nContent-Type: text/plain\r\n\r\nbye\r\n--${boundary}--\r\n`,
		)
		const upRes = await sendHttpRequest(
			(req, res) => handleFileUpload(req, res, "phone"),
			{
				method: "POST",
				path: "/api/files/upload",
				headers: {
					"content-type": `multipart/form-data; boundary=${boundary}`,
					"content-length": String(body.length),
				},
				body,
			},
		)
		const { fileId, path: diskPath } = JSON.parse(upRes.body) as {
			fileId: string
			path: string
		}
		fs.rmSync(path.dirname(diskPath), { recursive: true, force: true })

		const delRes = await sendHttpRequest(handleFileDelete, {
			method: "DELETE",
			path: `/api/files?fileId=${fileId}`,
		})
		expect(delRes.statusCode).toBe(200)
		expect(JSON.parse(delRes.body)).toEqual({ ok: true })
	})

	it("returns 404 when deleting an unknown fileId", async () => {
		const delRes = await sendHttpRequest(handleFileDelete, {
			method: "DELETE",
			path: "/api/files?fileId=nonexistent-id",
		})
		expect(delRes.statusCode).toBe(404)
		expect(JSON.parse(delRes.body)).toEqual({ error: "File not found" })
	})
})
