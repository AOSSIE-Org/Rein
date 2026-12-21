import type { IncomingMessage, ServerResponse } from "node:http"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { json, parseRequestUrl, requireAuth } from "../utils.ts"
import logger from "../../../utils/logger.ts"
import { getUploadDir } from "../../../utils/configHelper.ts"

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

/** Parse a multipart/form-data body and return the first file field. */
function parseMultipart(
	req: IncomingMessage,
): Promise<{ name: string; mimeType: string; data: Buffer }> {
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

		const declaredLength = Number(req.headers["content-length"])
		if (declaredLength > MAX_FILE_BYTES) {
			// Drain (not destroy) so the client finishes sending and can read the 413.
			req.resume()
			reject(new PayloadTooLargeError())
			return
		}

		const chunks: Buffer[] = []
		let totalSize = 0
		let aborted = false

		req.on("data", (chunk: Buffer) => {
			if (aborted) return
			totalSize += chunk.length
			if (totalSize > MAX_FILE_BYTES) {
				// Keep draining instead of destroying the socket, otherwise the
				// client gets a connection reset and never sees the 413.
				aborted = true
				chunks.length = 0
				reject(new PayloadTooLargeError())
				return
			}
			chunks.push(chunk)
		})

		req.on("end", () => {
			if (aborted) return
			try {
				const body = Buffer.concat(chunks)
				const bodyStr = body.toString("binary")

				// Find the first part header block
				const firstBoundaryIdx = bodyStr.indexOf(boundary)
				if (firstBoundaryIdx === -1) throw new Error("Malformed multipart body")

				const headerStart = firstBoundaryIdx + boundary.length + 2 // skip \r\n
				const headerEnd = bodyStr.indexOf("\r\n\r\n", headerStart)
				if (headerEnd === -1) throw new Error("Malformed multipart headers")

				const headerBlock = bodyStr.slice(headerStart, headerEnd)

				// Extract filename from Content-Disposition
				const nameMatch = headerBlock.match(/filename="([^"]+)"/)
				const name = nameMatch ? nameMatch[1] : "file"

				// Extract Content-Type
				const ctMatch = headerBlock.match(/Content-Type:\s*([^\r\n]+)/i)
				const mimeType = ctMatch
					? ctMatch[1].trim()
					: "application/octet-stream"

				// Extract binary data (between header end and next boundary)
				const dataStart = headerEnd + 4 // skip \r\n\r\n
				const nextBoundary = bodyStr.indexOf(`\r\n${boundary}`, dataStart)
				const dataEnd = nextBoundary !== -1 ? nextBoundary : bodyStr.length

				const data = body.slice(dataStart, dataEnd)
				resolve({ name, mimeType, data })
			} catch (err) {
				reject(err)
			}
		})

		req.on("error", reject)
	})
}

// ---------------------------------------------------------------------------
// Public route handlers
// ---------------------------------------------------------------------------

/** POST /api/files/upload  — upload a file to host upload folder & broadcast notification */
export async function handleFileUpload(
	req: IncomingMessage,
	res: ServerResponse,
	uploadedBy: string,
): Promise<void> {
	if (!requireAuth(req, res)) return

	try {
		const { name, mimeType, data } = await parseMultipart(req)

		const uploadDir = getUploadDir()
		// Normalize Windows slashes and extract safe basename
		const normalizedName = name.replace(/\\/g, "/")
		const safeName = path.basename(normalizedName)
		if (!safeName || safeName === "." || safeName === "..") {
			json(res, 400, { ok: false, error: "Invalid file name" })
			return
		}

		const id = randomUUID()
		const targetDir = path.join(uploadDir, id)
		await fs.promises.mkdir(targetDir, { recursive: true })
		const filePath = path.join(targetDir, safeName)

		// Save uploaded file to host disk asynchronously
		await fs.promises.writeFile(filePath, data)
		const file: SharedFile = {
			id,
			name: safeName,
			mimeType,
			size: data.length,
			uploadedAt: Date.now(),
			uploadedBy,
			diskPath: filePath,
		}
		fileStore.set(id, file)
		logger.info(
			`File uploaded to ${filePath} (${data.length} bytes) by ${uploadedBy}`,
		)

		// Notify all SSE subscribers
		broadcastFileEvent({
			type: "incoming-file",
			fileId: id,
			name: safeName,
			size: data.length,
			mimeType,
			uploadedAt: file.uploadedAt,
			uploadedBy,
		})

		json(res, 200, { ok: true, fileId: id, path: filePath })
	} catch (err) {
		logger.error(`File upload error: ${String(err)}`)
		if (err instanceof PayloadTooLargeError) {
			json(res, 413, { ok: false, error: err.message })
			return
		}
		json(res, 400, { ok: false, error: String(err) })
	}
}

export const BROWSE_STAT_CONCURRENCY = 16

function isNotFoundError(err: unknown): boolean {
	return (
		typeof err === "object" &&
		err !== null &&
		"code" in err &&
		err.code === "ENOENT"
	)
}

async function statDefaultDir(defaultDir: string): Promise<fs.Stats> {
	try {
		return await fs.promises.stat(defaultDir)
	} catch (err) {
		if (isNotFoundError(err)) {
			await fs.promises.mkdir(defaultDir, { recursive: true })
			return await fs.promises.stat(defaultDir)
		}
		throw err
	}
}

async function resolveBrowseDirectory(
	reqPath: string | null,
	defaultDir: string,
): Promise<string> {
	let targetPath = reqPath ? path.resolve(reqPath) : defaultDir
	let stat: fs.Stats

	if (targetPath === defaultDir) {
		stat = await statDefaultDir(defaultDir)
	} else {
		try {
			stat = await fs.promises.stat(targetPath)
		} catch {
			targetPath = defaultDir
			stat = await statDefaultDir(defaultDir)
		}
	}

	return stat.isDirectory() ? targetPath : path.dirname(targetPath)
}

// Bound stat concurrency so large directories do not flood libuv or stall the event loop.
async function mapWithConcurrency<T, R>(
	items: readonly T[],
	concurrency: number,
	mapper: (item: T) => Promise<R | null>,
): Promise<R[]> {
	const results: R[] = []
	let nextIndex = 0
	const workerCount = Math.min(concurrency, items.length)

	async function worker(): Promise<void> {
		while (nextIndex < items.length) {
			const currentIndex = nextIndex++
			const mapped = await mapper(items[currentIndex])
			if (mapped !== null) {
				results.push(mapped)
			}
		}
	}

	await Promise.all(Array.from({ length: workerCount }, () => worker()))
	return results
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
	const defaultDir = getUploadDir()

	try {
		const targetPath = await resolveBrowseDirectory(reqPath, defaultDir)

		const entries = await fs.promises.readdir(targetPath, {
			withFileTypes: true,
		})
		const visibleEntries = entries.filter(
			(entry) => !entry.name.startsWith("."),
		)
		const items = await mapWithConcurrency(
			visibleEntries,
			BROWSE_STAT_CONCURRENCY,
			async (entry): Promise<DirectoryItem | null> => {
				const fullPath = path.join(targetPath, entry.name)
				try {
					const entryStat = await fs.promises.stat(fullPath)
					const isDir = entryStat.isDirectory()
					return {
						name: entry.name,
						path: fullPath,
						isDir,
						size: isDir ? 0 : entryStat.size,
						mimeType: isDir ? "directory" : getMimeType(entry.name),
						modifiedAt: entryStat.mtimeMs,
					}
				} catch {
					// Skip unreadable files/symlinks
					return null
				}
			},
		)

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
		const targetPath = path.resolve(filePathParam)

		let stat: fs.Stats
		try {
			stat = fs.statSync(targetPath)
		} catch {
			json(res, 404, { error: "File not found" })
			return
		}
		if (!stat.isFile()) {
			json(res, 404, { error: "File not found" })
			return
		}
		const fileName = path.basename(targetPath)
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
			clearInterval(keepAlive)
			notifyClients.delete(res)
		}
	}, 15_000)

	const cleanup = () => {
		clearInterval(keepAlive)
		notifyClients.delete(res)
	}
	res.on("close", cleanup)
	res.on("error", cleanup)
}
