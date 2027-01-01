import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { handleFileUpload } from "@/server/signalling/handlers/fileShare.ts"

const state = vi.hoisted(() => ({ root: "" }))

vi.mock("@/utils/configHelper.ts", () => ({
	getUploadDir: () => state.root,
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

const BOUNDARY = "X-BOUNDARY"

/** An upload whose part headers are raw UTF-8 bytes, as a browser sends them. */
function uploadRequest(filename: string, data: Buffer): IncomingMessage {
	const body = Buffer.concat([
		Buffer.from(`--${BOUNDARY}\r\n`),
		Buffer.from(
			`Content-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
			"utf8",
		),
		data,
		Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
	])
	const req = Readable.from([body]) as unknown as IncomingMessage
	Object.assign(req, {
		url: "/api/files/upload",
		headers: {
			host: "localhost",
			"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
		},
		socket: { remoteAddress: "127.0.0.1" },
	})
	return req
}

function fakeResponse() {
	const writes: string[] = []
	const res = {
		statusCode: 0,
		writeHead(status: number) {
			res.statusCode = status
			return res
		},
		setHeader() {},
		end(chunk?: string) {
			if (chunk) writes.push(String(chunk))
		},
		body: () => JSON.parse(writes.join("")) as { path?: string },
	}
	return res
}

describe("file upload names", () => {
	// Uploads stream to disk, so use a real temp folder.
	beforeEach(() => {
		state.root = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-utf8-"))
	})

	afterEach(() => {
		fs.rmSync(state.root, { recursive: true, force: true })
	})

	async function upload(filename: string, data = Buffer.from("hello")) {
		const res = fakeResponse()
		await handleFileUpload(
			uploadRequest(filename, data),
			res as unknown as ServerResponse,
			"phone",
		)
		return res
	}

	it.each([
		"résumé.pdf",
		"Fotos März.jpg",
		"मेरी फ़ाइल.txt",
		"ഫയൽ.png",
		"写真.jpeg",
		"party 🎉.mp4",
	])("keeps the UTF-8 file name %s", async (name) => {
		const res = await upload(name)

		expect(res.statusCode).toBe(200)
		const saved = res.body().path ?? ""
		expect(path.basename(saved)).toBe(name)
		expect(fs.readdirSync(path.dirname(saved))).toEqual([name])
	})

	it("still strips a Windows path sent as the file name", async () => {
		const res = await upload("C:\\Users\\me\\résumé.pdf")

		expect(path.basename(res.body().path ?? "")).toBe("résumé.pdf")
	})

	it("keeps binary file data byte for byte", async () => {
		const data = Buffer.from([0x00, 0xc3, 0xa9, 0xff, 0x80, 0x0d, 0x0a, 0x7f])
		const res = await upload("blob.bin", data)

		expect(Buffer.compare(fs.readFileSync(res.body().path ?? ""), data)).toBe(0)
	})
})
