import { EventEmitter } from "node:events"
import fs from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import path from "node:path"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
	handleFileList,
	handleFileUpload,
	parseFilename,
} from "@/server/signalling/handlers/fileShare.ts"

vi.mock("@/utils/configHelper.ts", () => ({
	getUploadDir: () => "/tmp/rein-test-uploads",
}))

vi.mock("@/utils/logger.ts", () => ({
	default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

const BOUNDARY = "X-BOUNDARY"

/** Build an upload request whose part headers and data are raw bytes, as a browser sends them. */
function uploadRequest(
	disposition: string,
	data: Buffer,
	contentType = "application/octet-stream",
): IncomingMessage {
	const body = Buffer.concat([
		Buffer.from(`--${BOUNDARY}\r\n`),
		Buffer.from(
			`Content-Disposition: form-data; name="file"; ${disposition}\r\nContent-Type: ${contentType}\r\n\r\n`,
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

class FakeResponse extends EventEmitter {
	statusCode = 0
	writes: string[] = []
	writeHead(status: number) {
		this.statusCode = status
		return this
	}
	write(chunk: string) {
		this.writes.push(String(chunk))
		return true
	}
	end(chunk?: string) {
		if (chunk) this.writes.push(String(chunk))
	}
	body(): {
		ok: boolean
		path?: string
		fileId?: string
		files?: { id: string; mimeType: string }[]
	} {
		return JSON.parse(this.writes.join(""))
	}
}

describe("file upload names", () => {
	let writeFile: ReturnType<typeof vi.spyOn>

	beforeEach(() => {
		vi.spyOn(fs.promises, "mkdir").mockResolvedValue(undefined)
		writeFile = vi.spyOn(fs.promises, "writeFile").mockResolvedValue(undefined)
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	async function upload(
		disposition: string,
		data = Buffer.from("hello"),
		contentType?: string,
	) {
		const res = new FakeResponse()
		await handleFileUpload(
			uploadRequest(disposition, data, contentType),
			res as unknown as ServerResponse,
			"phone",
		)
		return res
	}

	function storedMimeType(fileId?: string) {
		const list = new FakeResponse()
		handleFileList(
			uploadRequest("", Buffer.alloc(0)),
			list as unknown as ServerResponse,
		)
		return list.body().files?.find((f) => f.id === fileId)?.mimeType
	}

	it.each([
		"résumé.pdf",
		"Fotos März.jpg",
		"मेरी फ़ाइल.txt",
		"ഫയൽ.png",
		"写真.jpeg",
		"party 🎉.mp4",
	])("keeps the UTF-8 file name %s", async (name) => {
		const res = await upload(`filename="${name}"`)

		expect(res.statusCode).toBe(200)
		expect(path.basename(res.body().path ?? "")).toBe(name)
		expect(path.basename(String(writeFile.mock.calls[0][0]))).toBe(name)
	})

	it("decodes an RFC 5987 filename* parameter", async () => {
		const res = await upload(
			`filename="resume.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`,
		)

		expect(path.basename(res.body().path ?? "")).toBe("résumé.pdf")
	})

	it("keeps an escaped quote in the file name", async () => {
		const res = await upload(`filename="a\\"b.txt"`)

		expect(path.basename(res.body().path ?? "")).toBe('a"b.txt')
	})

	it("still strips a Windows path sent as the file name", async () => {
		const res = await upload(`filename="C:\\Users\\me\\résumé.pdf"`)

		expect(path.basename(res.body().path ?? "")).toBe("résumé.pdf")
	})

	it("refuses a part header far larger than any real one", async () => {
		const res = await upload(`filename="a.txt"${";".repeat(20_000)}`)

		expect(res.statusCode).toBe(400)
		expect(writeFile).not.toHaveBeenCalled()
	})

	it("stores a Content-Type that a response header can carry", async () => {
		const uploaded = await upload(`filename="a.txt"`, undefined, "text/中文")

		expect(storedMimeType(uploaded.body().fileId)).toBe(
			"application/octet-stream",
		)
	})

	it("reads the Content-Type from its own header line, not the file name", async () => {
		const uploaded = await upload(
			`filename="x Content-Type: text/html"`,
			undefined,
			"image/png",
		)

		expect(storedMimeType(uploaded.body().fileId)).toBe("image/png")
	})

	it("keeps a Content-Type with a tab, which a header can carry", async () => {
		const type = 'text/plain; a="b\tc"'
		const uploaded = await upload(`filename="a.txt"`, undefined, type)

		expect(storedMimeType(uploaded.body().fileId)).toBe(type)
	})

	it("does not read a Content-Type after a Unicode line separator in the file name", async () => {
		const uploaded = await upload(
			`filename="x\u2028Content-Type: text/html"`,
			undefined,
			"image/png",
		)

		expect(storedMimeType(uploaded.body().fileId)).toBe("image/png")
	})

	it("keeps binary file data byte for byte", async () => {
		const data = Buffer.from([0x00, 0xc3, 0xa9, 0xff, 0x80, 0x0d, 0x0a, 0x7f])
		await upload(`filename="blob.bin"`, data)

		expect(Buffer.compare(writeFile.mock.calls[0][1] as Buffer, data)).toBe(0)
	})
})

describe("parseFilename", () => {
	it("falls back to the plain filename when filename* is malformed", () => {
		expect(
			parseFilename(`form-data; filename="a.txt"; filename*=UTF-8''%E0%A4`),
		).toBe("a.txt")
	})

	it("ignores filename* text inside a quoted plain filename", () => {
		expect(
			parseFilename(
				`form-data; name="file"; filename="filename*=UTF-8''notes.txt"`,
			),
		).toBe("filename*=UTF-8''notes.txt")
	})

	it("keeps a semicolon inside a quoted filename", () => {
		expect(parseFilename(`form-data; filename="report; final.pdf"`)).toBe(
			"report; final.pdf",
		)
	})

	it("reads the Content-Disposition line of a full header block", () => {
		expect(
			parseFilename(
				`Content-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain`,
			),
		).toBe("a.txt")
	})

	it("reads an escaped backslash before the closing quote", () => {
		expect(parseFilename(`form-data; filename="a\\\\"; name="x"`)).toBe("a\\")
	})

	it("reads a raw backslash before the closing quote and a later parameter", () => {
		expect(parseFilename(`form-data; filename="dir\\"; size=1`)).toBe("dir\\")
		expect(parseFilename(`form-data; filename="dir\\"; size="1"`)).toBe("dir\\")
		expect(parseFilename(`form-data; filename="dir\\"`)).toBe("dir\\")
	})

	it("keeps an escaped quote followed by a semicolon inside the name", () => {
		expect(parseFilename(`form-data; filename="a\\";b.txt"`)).toBe('a";b.txt')
	})

	it("keeps parameter-looking text after an escaped quote inside the name", () => {
		expect(parseFilename(`form-data; filename="a\\";size=1.txt"`)).toBe(
			'a";size=1.txt',
		)
	})

	it("parses a header full of empty parameters in linear time", () => {
		const header = `form-data; filename="a.txt"${";".repeat(1_000_000)}`
		const started = performance.now()

		expect(parseFilename(header)).toBe("a.txt")
		expect(performance.now() - started).toBeLessThan(500)
	})

	it("reads a header full of line breaks in linear time", () => {
		const started = performance.now()

		expect(parseFilename(`${"\n".repeat(50_000)}x`)).toBeNull()
		expect(performance.now() - started).toBeLessThan(500)
	})

	it("returns null when the part has no file name", () => {
		expect(parseFilename(`form-data; name="file"`)).toBeNull()
	})
})
