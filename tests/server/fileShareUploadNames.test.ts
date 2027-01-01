import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { handleFileUpload } from "@/server/signalling/handlers/fileShare.ts"

let tempDir = ""

vi.mock("@/utils/configHelper.ts", () => ({
	getUploadDir: () => tempDir,
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

class FakeResponse extends EventEmitter {
	statusCode = 0
	body = ""
	writeHead(status: number) {
		this.statusCode = status
		return this
	}
	end(chunk?: string | Buffer) {
		if (chunk) this.body += chunk.toString()
	}
}

async function upload(fileName: string) {
	const boundary = "rein-test"
	const req = Readable.from([
		Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${boundary}--\r\n`,
		),
	]) as unknown as IncomingMessage
	Object.assign(req, {
		url: "/api/files/upload",
		headers: {
			host: "localhost",
			"content-type": `multipart/form-data; boundary=${boundary}`,
		},
		socket: { remoteAddress: "127.0.0.1" },
	})
	const res = new FakeResponse()
	await handleFileUpload(req, res as unknown as ServerResponse, "phone")
	return { status: res.statusCode, ...JSON.parse(res.body) }
}

describe("upload file names on a Windows host", () => {
	const originalPlatform = process.platform

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-names-"))
		Object.defineProperty(process, "platform", { value: "win32" })
	})

	afterEach(() => {
		Object.defineProperty(process, "platform", { value: originalPlatform })
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it.each([
		["10:30 notes.txt", "10_30 notes.txt"],
		["a:b.txt", "a_b.txt"],
		["what? <a|b> *.txt", "what_ _a_b_ _.txt"],
		["C:\\Users\\me\\notes.txt", "notes.txt"],
		["plain name.txt", "plain name.txt"],
		["notes.", "notes"],
		["notes ", "notes"],
		["what?. .", "what_"],
	])("saves %s as %s with its contents", async (sent, saved) => {
		const result = await upload(sent)

		expect(result).toMatchObject({ status: 200, ok: true })
		expect(path.basename(result.path)).toBe(saved)
		expect(fs.readdirSync(path.dirname(result.path))).toEqual([saved])
		expect(fs.readFileSync(result.path, "utf8")).toBe("hello")
	})

	it.each(["..", "docs/..", "..."])("rejects %s", async (sent) => {
		expect(await upload(sent)).toMatchObject({ status: 400, ok: false })
	})
})
