import type { IncomingMessage, ServerResponse } from "node:http"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { json, parseRequestUrl, requireAuth } from "../utils.ts"
import logger from "../../../utils/logger.ts"
import { getUploadDir } from "../../../utils/configHelper.ts"
import { isLoopbackAddress } from "../../../utils/net.ts"

// ---------------------------------------------------------------------------
// In-memory file store & directory browser types
// ---------------------------------------------------------------------------

export interface SharedFile {
	id: string
	name: string
	size: number
	mimeType: string
	uploadedAt: number
	uploadedBy: string
	diskPath: string
}

export interface DirectoryItem {
	name: string
	path: string
	isDir: boolean
	size: number
	mimeType: string
	modifiedAt: number
}

export type BrowseSortBy = "modifiedAt" | "name" | "size" | "type"
export type BrowseSortOrder = "asc" | "desc"

const VALID_SORT_BY = new Set<BrowseSortBy>([
	"modifiedAt",
	"name",
	"size",
	"type",
])

function parseSortBy(raw: string | null): BrowseSortBy {
	return raw && VALID_SORT_BY.has(raw as BrowseSortBy)
		? (raw as BrowseSortBy)
		: "modifiedAt"
}

function parseSortOrder(raw: string | null): BrowseSortOrder {
	return raw === "asc" ? "asc" : "desc"
}

export function sortDirectoryItems(
	items: DirectoryItem[],
	sortBy: BrowseSortBy = "modifiedAt",
	sortOrder: BrowseSortOrder = "desc",
): DirectoryItem[] {
	const dir = sortOrder === "asc" ? 1 : -1
	return [...items].sort((a, b) => {
		if (sortBy === "type") {
			if (a.isDir && !b.isDir) return -1
			if (!a.isDir && b.isDir) return 1
			if (!a.isDir && !b.isDir) {
				const mimeDiff = a.mimeType.localeCompare(b.mimeType)
				if (mimeDiff !== 0) return mimeDiff * dir
			}
			return a.name.localeCompare(b.name) * dir
		}

		if (sortBy === "modifiedAt") {
			const diff = a.modifiedAt - b.modifiedAt
			if (diff !== 0) return diff * dir
			return a.name.localeCompare(b.name)
		}

		if (sortBy === "size") {
			const diff = a.size - b.size
			if (diff !== 0) return diff * dir
			return a.name.localeCompare(b.name)
		}

		return a.name.localeCompare(b.name) * dir
	})
}

const fileStore = new Map<string, SharedFile>()
const notifyClients = new Set<ServerResponse>()

const MAX_FILE_BYTES = 512 * 1024 * 1024 // 512 MB hard ceiling

class PayloadTooLargeError extends Error {
	constructor() {
		super(`File exceeds ${MAX_FILE_BYTES / (1024 * 1024)} MB limit`)
		this.name = "PayloadTooLargeError"
	}
}

class InvalidFileNameError extends Error {
	constructor() {
		super("Invalid file name")
		this.name = "InvalidFileNameError"
	}
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function getMimeType(fileName: string): string {
	const ext = path.extname(fileName).toLowerCase()
	const map: Record<string, string> = {
		".png": "image/png",
		".jpg": "image/jpeg",
		".jpeg": "image/jpeg",
		".gif": "image/gif",
		".svg": "image/svg+xml",
		".webp": "image/webp",
		".mp4": "video/mp4",
		".webm": "video/webm",
		".mkv": "video/x-matroska",
		".avi": "video/x-msvideo",
		".mp3": "audio/mpeg",
		".wav": "audio/wav",
		".ogg": "audio/ogg",
		".flac": "audio/flac",
		".pdf": "application/pdf",
		".json": "application/json",
		".txt": "text/plain",
		".md": "text/markdown",
		".ts": "text/plain",
		".js": "text/plain",
		".tsx": "text/plain",
		".css": "text/css",
		".html": "text/html",
		".py": "text/plain",
		".c": "text/plain",
		".cpp": "text/plain",
		".zip": "application/zip",
		".tar": "application/x-tar",
		".gz": "application/gzip",
		".7z": "application/x-7z-compressed",
	}
	return map[ext] ?? "application/octet-stream"
}

function broadcastFileEvent(event: unknown): void {
	const payload = `data: ${JSON.stringify(event)}\n\n`
	for (const res of notifyClients) {
		try {
			res.write(payload)
		} catch {
			notifyClients.delete(res)
		}
	}
}

// The part headers sit in the first few hundred bytes of the body; cap how much
// is held while looking for them.
const MAX_PART_HEADER_BYTES = 64 * 1024

// An unfinished upload is a hidden file whose own name marks it, so it stays
// private in any folder, without the upload root or in-memory state. That
// holds after a restart and after Rein switches between upload folders.
const stagingName =
	/^\.rein-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.partial$/i

function isPendingUpload(realFile: string): boolean {
	return stagingName.test(path.basename(realFile))
}

function isPadding(byte: number): boolean {
	return byte === 32 || byte === 9
}

// A boundary-like byte sequence can occur inside a file. Only accept a
// complete delimiter line, allowing transport padding (RFC 2046, section 5.1.1).
function delimiterSuffix(buf: Buffer, offset: number, eof: boolean) {
	const start = offset
	const closing = buf[offset] === 45 && buf[offset + 1] === 45
	if (closing) offset += 2
	while (isPadding(buf[offset])) {
		// Bound lookahead even if an entire upload consists of padding.
		if (offset - start >= MAX_PART_HEADER_BYTES) return "data"
		offset++
	}
	if (closing && eof && offset === buf.length) return "end"
	if (buf[offset] === 13 && buf[offset + 1] === 10) return "end"
	if (!eof && offset + 1 >= buf.length) return "incomplete"
	return "data"
}

interface ReceivedUpload {
	id: string
	name: string
	mimeType: string
	size: number
	diskPath: string
}

/**
 * Stream the first file part of a multipart/form-data body to
 * a private directory and publish it by rename after the file closes.
 * V8 strings stop just under MAX_FILE_BYTES, and buffering costs RAM (#681).
 */
function receiveUpload(
	req: IncomingMessage,
	uploadDir: string,
): Promise<ReceivedUpload> {
	return new Promise((resolve, reject) => {
		const contentType = req.headers["content-type"] ?? ""
		const boundaryMatch = contentType.match(
			/\bboundary\s*=\s*(?:"([^"]+)"|([^;"\s]+))/i,
		)
		const boundaryValue = boundaryMatch?.[1] ?? boundaryMatch?.[2]
		if (!boundaryValue) {
			reject(new Error("Missing multipart boundary"))
			return
		}
		const boundary = `--${boundaryValue}`
		const delimiter = Buffer.from(`\r\n${boundary}`)

		const declaredLength = Number(req.headers["content-length"])
		if (declaredLength > MAX_FILE_BYTES) {
			// Drain (not destroy) so the client finishes sending and can read the 413.
			req.resume()
			reject(new PayloadTooLargeError())
			return
		}

		let head: Buffer | null = Buffer.allocUnsafe(MAX_PART_HEADER_BYTES)
		let headLength = 0
		let headerStart = -1
		let tail: Buffer = Buffer.alloc(0) // file bytes that may be the start of the delimiter
		let padded: Buffer | undefined
		let partDone = false
		let received = 0
		let size = 0
		let ended = false
		let settled = false
		let pendingPath: string | null = null
		let publishDir: string | null = null
		let upload: ReceivedUpload | null = null
		let out: fs.WriteStream | null = null
		let opening: Promise<void> = Promise.resolve()

		const malformed = (buf: Buffer) =>
			new Error(
				buf.indexOf(boundary) === -1
					? "Malformed multipart body"
					: "Malformed multipart headers",
			)

		const cleanup = async () => {
			await opening.catch(() => {})
			const stream = out
			if (stream && !stream.closed) {
				// Wait for the handle to close, otherwise Windows refuses the delete.
				const closed = new Promise<void>((done) => {
					stream.once("close", () => done())
				})
				stream.destroy()
				await closed
			}
			// Remove only this upload's own files. An unfinished file that fails to
			// be removed stays hidden and is never served.
			if (pendingPath) await fs.promises.rm(pendingPath, { force: true })
			if (publishDir) {
				await fs.promises.rm(publishDir, { recursive: true, force: true })
			}
		}

		const rejectAfterCleanup = (err: unknown) => {
			cleanup()
				.catch((e) => logger.warn(`Upload cleanup failed: ${String(e)}`))
				.finally(() => reject(err))
		}

		const fail = (err: unknown) => {
			if (settled) return
			settled = true
			// Drain the socket so the client can still read the error response.
			req.resume()
			rejectAfterCleanup(err)
		}

		const write = (stream: fs.WriteStream, data: Buffer) => {
			if (data.length === 0) return
			size += data.length
			if (!stream.write(data)) {
				req.pause()
				stream.once("drain", () => {
					if (!settled) req.resume()
				})
			}
		}

		const feedBody = (stream: fs.WriteStream, chunk: Buffer, eof = false) => {
			if (partDone) return
			// Only scan newly arrived padding. Recheck the whole candidate once
			// we can decide whether to discard it or write it as file data.
			if (
				padded &&
				!eof &&
				tail.length + chunk.length <= padded.length &&
				chunk.every(isPadding)
			) {
				chunk.copy(padded, tail.length)
				tail = padded.subarray(0, tail.length + chunk.length)
				return
			}
			const buf = tail.length > 0 ? Buffer.concat([tail, chunk]) : chunk
			let cut = Math.max(0, buf.length - delimiter.length + 1)
			let pos = buf.indexOf(delimiter)
			while (pos !== -1) {
				const suffix = delimiterSuffix(buf, pos + delimiter.length, eof)
				if (suffix !== "data") {
					cut = pos
					partDone = suffix === "end"
					break
				}
				pos = buf.indexOf(delimiter, pos + 1)
			}
			write(stream, buf.subarray(0, cut))
			if (partDone) return
			const rest = buf.subarray(cut)
			if (
				pos !== -1 &&
				rest.length > delimiter.length &&
				isPadding(rest[rest.length - 1])
			) {
				padded ??= Buffer.allocUnsafe(delimiter.length + MAX_PART_HEADER_BYTES)
				rest.copy(padded)
				tail = padded.subarray(0, rest.length)
			} else {
				padded = undefined
				tail = Buffer.from(rest)
			}
		}

		const finish = () => {
			if (!out || !upload) return
			// The closing delimiter may end at EOF without a final CRLF.
			if (!partDone) feedBody(out, Buffer.alloc(0), true)
			if (!partDone) {
				fail(new Error("Malformed multipart body"))
				return
			}
			const done = upload
			out.once("close", () => {
				if (settled) return
				if (!pendingPath) {
					fail(new Error("Upload file was not created"))
					return
				}
				settled = true
				const pending = pendingPath
				const dir = path.dirname(done.diskPath)
				fs.promises
					.mkdir(dir)
					.then(() => {
						publishDir = dir
						return fs.promises.rename(pending, done.diskPath)
					})
					.then(() => {
						pendingPath = null
						publishDir = null
						resolve({ ...done, size })
					}, rejectAfterCleanup)
			})
			out.end()
		}

		const feedHead = (storage: Buffer, chunk: Buffer) => {
			const previous = headLength
			headLength += chunk.copy(storage, previous)
			const buf = storage.subarray(0, headLength)
			// Search only new bytes and the overlap for a split boundary or CRLF.
			if (headerStart === -1) {
				const start = buf.indexOf(
					boundary,
					Math.max(0, previous - boundary.length + 1),
				)
				if (start !== -1) headerStart = start + boundary.length + 2
			}
			const headerEnd =
				headerStart === -1
					? -1
					: buf.indexOf("\r\n\r\n", Math.max(headerStart, previous - 3))
			if (headerEnd === -1) {
				if (headLength === MAX_PART_HEADER_BYTES) fail(malformed(buf))
				return
			}
			head = null
			const body = chunk.subarray(headerEnd + 4 - previous)

			const headerBlock = buf
				.subarray(headerStart, headerEnd)
				.toString("binary")
			const nameMatch = headerBlock.match(/filename="([^"]+)"/)
			// headerBlock holds one character per byte; browsers send the name as
			// raw UTF-8 bytes, so decode it as UTF-8 (fixes "rÃ©sumÃ©.pdf").
			const name = nameMatch
				? Buffer.from(nameMatch[1], "binary").toString("utf8")
				: "file"
			const ctMatch = headerBlock.match(/Content-Type:\s*([^\r\n]+)/i)
			const mimeType = ctMatch ? ctMatch[1].trim() : "application/octet-stream"

			// Normalize Windows slashes and extract safe basename
			let normalizedName = name.replace(/\\/g, "/")
			if (process.platform === "win32") {
				// Windows can't store these; it saves "10:30.txt" as an empty file "10".
				normalizedName = normalizedName.replace(/[<>:"|?*]/g, "_")
			}
			let safeName = path.basename(normalizedName)
			if (process.platform === "win32") {
				// Windows programs can't open names that end in a dot or space.
				// The lookbehind keeps this fast for names with long runs of dots.
				safeName = safeName.replace(/(?<![. ])[. ]+$/, "")
			}
			if (
				!safeName ||
				safeName === "." ||
				safeName === ".." ||
				safeName.includes("\0") ||
				// Reserved for unfinished uploads, which are never served by path.
				stagingName.test(safeName)
			) {
				fail(new InvalidFileNameError())
				return
			}

			const id = randomUUID()
			const partial = path.join(uploadDir, `.rein-${id}.partial`)
			// Hold the rest of the body until the file is open.
			req.pause()
			// The upload folder is created here, on the upload path only.
			opening = fs.promises
				.mkdir(uploadDir, { recursive: true })
				.then(() => {
					if (settled) return
					const diskPath = path.join(uploadDir, id, safeName)
					upload = { id, name: safeName, mimeType, size: 0, diskPath }
					// "wx" never opens an existing file. Own it only once it opens, so a
					// failed open never removes a file another upload created.
					const stream = fs.createWriteStream(partial, { flags: "wx" })
					stream.once("open", () => {
						pendingPath = partial
					})
					out = stream
					stream.on("error", fail)
					feedBody(stream, body)
					if (ended) finish()
					else if (!stream.writableNeedDrain) req.resume()
				})
				// createWriteStream throws synchronously for some names (e.g. a NUL byte).
				.catch(fail)
		}

		req.on("data", (chunk: Buffer) => {
			if (settled) return
			received += chunk.length
			if (received > MAX_FILE_BYTES) {
				fail(new PayloadTooLargeError())
				return
			}
			if (head) feedHead(head, chunk)
			else if (out) feedBody(out, chunk)
		})

		req.on("end", () => {
			ended = true
			if (settled) return
			if (head) fail(malformed(head.subarray(0, headLength)))
			else finish()
		})

		req.on("error", fail)
		// A client that disconnects mid-upload closes the request without "end".
		req.on("close", () => {
			if (!ended) fail(new Error("Upload aborted"))
		})
	})
}

// ---------------------------------------------------------------------------
// Public route handlers
// ---------------------------------------------------------------------------

/**
 * True for any 127.0.0.0/8 address (also in ::ffff: mapped form) and ::1.
 */
function isLoopbackUploader(remoteAddress?: string | null): boolean {
	if (!remoteAddress) return false
	if (isLoopbackAddress(remoteAddress)) return true
	const ipv4 = remoteAddress.startsWith("::ffff:")
		? remoteAddress.slice("::ffff:".length)
		: remoteAddress
	const parts = ipv4.split(".")
	if (parts.length !== 4) return false
	if (parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return false
	return parts[0] === "127"
}

/**
 * Label for whoever sent an upload: the host itself when the request came
 * from loopback, otherwise the remote client.
 */
export function uploaderLabel(
	remoteAddress?: string | null,
): "host" | "remote" {
	return isLoopbackUploader(remoteAddress) ? "host" : "remote"
}

/** POST /api/files/upload  — upload a file to host upload folder & broadcast notification */
export async function handleFileUpload(
	req: IncomingMessage,
	res: ServerResponse,
	uploadedBy: string,
): Promise<void> {
	if (!requireAuth(req, res)) return

	try {
		const { id, name, mimeType, size, diskPath } = await receiveUpload(
			req,
			getUploadDir(),
		)
		const file: SharedFile = {
			id,
			name,
			mimeType,
			size,
			uploadedAt: Date.now(),
			uploadedBy,
			diskPath,
		}
		fileStore.set(id, file)
		logger.info(`File uploaded to ${diskPath} (${size} bytes) by ${uploadedBy}`)

		// Notify all SSE subscribers
		broadcastFileEvent({
			type: "incoming-file",
			fileId: id,
			name,
			size,
			mimeType,
			uploadedAt: file.uploadedAt,
			uploadedBy,
		})

		json(res, 200, { ok: true, fileId: id, path: diskPath })
	} catch (err) {
		if (err instanceof InvalidFileNameError) {
			json(res, 400, { ok: false, error: err.message })
			return
		}
		logger.error(`File upload error: ${String(err)}`)
		if (err instanceof PayloadTooLargeError) {
			json(res, 413, { ok: false, error: err.message })
			return
		}
		json(res, 400, { ok: false, error: String(err) })
	}
}

/** GET /api/files/browse?path=<dirPath>  — list host files and directories */
export async function handleFileBrowse(
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> {
	const url = parseRequestUrl(req)
	if (!url) {
		json(res, 400, { error: "Invalid request URL" })
		return
	}
	if (!requireAuth(req, res)) return

	const reqPath = url.searchParams.get("path")
	const sortBy = parseSortBy(url.searchParams.get("sortBy"))
	const sortOrder = parseSortOrder(url.searchParams.get("sortOrder"))
	const requested = reqPath ? path.resolve(reqPath) : null
	// Only fall back to the upload folder when no readable target was given.
	let targetPath =
		requested && fs.existsSync(requested) ? requested : getUploadDir()

	try {
		const stat = fs.statSync(targetPath)
		if (!stat.isDirectory()) targetPath = path.dirname(targetPath)

		const entries = await fs.promises.readdir(targetPath, {
			withFileTypes: true,
		})
		const items: DirectoryItem[] = []

		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue

			const fullPath = path.join(targetPath, entry.name)

			try {
				const entryStat = fs.statSync(fullPath)
				// A link can point at an unfinished upload under another name. Only
				// files are uploads; a folder with that name stays listed.
				if (
					entry.isSymbolicLink() &&
					entryStat.isFile() &&
					isPendingUpload(fs.realpathSync.native(fullPath))
				) {
					continue
				}
				const isDir = entry.isDirectory()
				items.push({
					name: entry.name,
					path: fullPath,
					isDir,
					size: isDir ? 0 : entryStat.size,
					mimeType: isDir ? "directory" : getMimeType(entry.name),
					modifiedAt: entryStat.mtimeMs,
				})
			} catch {
				// Skip unreadable files/symlinks
			}
		}

		const sortedItems = sortDirectoryItems(items, sortBy, sortOrder)

		const parentPath = path.dirname(targetPath)

		json(res, 200, {
			currentPath: targetPath,
			parentPath: parentPath !== targetPath ? parentPath : null,
			items: sortedItems,
		})
	} catch (err) {
		logger.error(`File browse error: ${String(err)}`)
		json(res, 500, { error: `Failed to read directory: ${String(err)}` })
	}
}

/** GET /api/files/list  — list available files (no data) */
export function handleFileList(
	req: IncomingMessage,
	res: ServerResponse,
): void {
	if (!requireAuth(req, res)) return
	const list = [...fileStore.values()].map((f) => ({
		id: f.id,
		name: f.name,
		size: f.size,
		mimeType: f.mimeType,
		uploadedAt: f.uploadedAt,
		uploadedBy: f.uploadedBy,
	}))
	json(res, 200, { files: list })
}

/** GET /api/files/download?path=<filePath> OR ?fileId=<id>  — stream file bytes */
export function handleFileDownload(
	req: IncomingMessage,
	res: ServerResponse,
): void {
	const url = parseRequestUrl(req)
	if (!url) {
		json(res, 400, { error: "Invalid request URL" })
		return
	}
	if (!requireAuth(req, res)) return
	const filePathParam = url.searchParams.get("path")
	const fileId = url.searchParams.get("fileId")

	if (filePathParam) {
		let targetPath: string
		let stat: fs.Stats
		try {
			targetPath = fs.realpathSync.native(path.resolve(filePathParam))
			stat = fs.statSync(targetPath)
			if (isPendingUpload(targetPath)) {
				json(res, 404, { error: "File not found" })
				return
			}
		} catch {
			json(res, 404, { error: "File not found" })
			return
		}
		if (!stat.isFile()) {
			json(res, 404, { error: "File not found" })
			return
		}
		const fileName = path.basename(path.resolve(filePathParam))
		const mimeType = getMimeType(fileName)

		res.writeHead(200, {
			"Content-Type": mimeType,
			"Content-Length": stat.size,
			"Content-Disposition": `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
		})
		const readStream = fs.createReadStream(targetPath)
		res.on("close", () => {
			readStream.destroy()
		})
		readStream.on("error", (err) => {
			logger.error(`Download stream error for ${targetPath}: ${err}`)
			if (!res.headersSent) {
				json(res, 500, { error: "Failed to stream file" })
			} else {
				res.destroy()
			}
		})
		readStream.pipe(res)
		logger.info(`File downloaded from path: ${targetPath}`)
		return
	}

	if (!fileId) {
		json(res, 400, { error: "Missing path or fileId" })
		return
	}
	const file = fileStore.get(fileId)
	if (!file) {
		json(res, 404, { error: "File not found" })
		return
	}

	let stat: fs.Stats
	try {
		stat = fs.statSync(file.diskPath)
	} catch {
		json(res, 404, { error: "File not found on disk" })
		return
	}
	if (!stat.isFile()) {
		json(res, 404, { error: "File not found on disk" })
		return
	}

	res.writeHead(200, {
		"Content-Type": file.mimeType,
		"Content-Length": stat.size,
		"Content-Disposition": `attachment; filename="${encodeURIComponent(file.name)}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
	})
	const readStream = fs.createReadStream(file.diskPath)
	res.on("close", () => {
		readStream.destroy()
	})
	readStream.on("error", (err) => {
		logger.error(`Download stream error for fileId ${fileId}: ${err}`)
		if (!res.headersSent) {
			json(res, 500, { error: "Failed to stream file" })
		} else {
			res.destroy()
		}
	})
	readStream.pipe(res)
	logger.info(`File downloaded: ${file.name} (${file.id})`)
}

/** DELETE /api/files?fileId=<id>  — remove a file */
export function handleFileDelete(
	req: IncomingMessage,
	res: ServerResponse,
): void {
	const url = parseRequestUrl(req)
	if (!url) {
		json(res, 400, { error: "Invalid request URL" })
		return
	}
	if (!requireAuth(req, res)) return
	const fileId = url.searchParams.get("fileId")
	if (!fileId) {
		json(res, 400, { error: "Missing fileId" })
		return
	}
	const deleted = fileStore.delete(fileId)
	if (deleted) {
		broadcastFileEvent({ type: "file-deleted", fileId })
		json(res, 200, { ok: true })
	} else {
		json(res, 404, { error: "File not found" })
	}
}

const notifyClientCleanups = new WeakMap<ServerResponse, () => void>()

export function closeFileShareEventClients(): void {
	for (const res of [...notifyClients]) {
		const cleanup = notifyClientCleanups.get(res)
		if (cleanup) {
			cleanup()
		} else {
			notifyClients.delete(res)
		}
		if (!res.writableEnded) {
			try {
				res.end()
			} catch {
				/* client gone already */
			}
		}
	}
}

/** GET /api/files/events  — SSE stream for file share notifications */
export function handleFileEvents(
	req: IncomingMessage,
	res: ServerResponse,
): void {
	if (!requireAuth(req, res)) return

	res.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
		"X-Accel-Buffering": "no",
	})
	res.write(": connected\n\n")

	// One snapshot of the whole list, so a client that reconnects replaces its
	// list instead of keeping files deleted or lost while it was away.
	const files = [...fileStore.values()].map((f) => ({
		fileId: f.id,
		name: f.name,
		size: f.size,
		mimeType: f.mimeType,
		uploadedAt: f.uploadedAt,
		uploadedBy: f.uploadedBy,
	}))
	try {
		res.write(`data: ${JSON.stringify({ type: "snapshot", files })}\n\n`)
	} catch {
		// End the stream so the client reconnects instead of waiting on one
		// that never gets the snapshot or later events.
		res.end()
		return
	}

	notifyClients.add(res)

	const keepAlive = setInterval(() => {
		try {
			res.write(": keep-alive\n\n")
		} catch {
			cleanup()
		}
	}, 15_000)

	const cleanup = () => {
		clearInterval(keepAlive)
		notifyClients.delete(res)
		notifyClientCleanups.delete(res)
	}
	notifyClientCleanups.set(res, cleanup)
	res.on("close", cleanup)
	res.on("error", cleanup)
}
