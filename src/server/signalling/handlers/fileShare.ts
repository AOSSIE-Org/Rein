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

const fileStore = new Map<string, SharedFile>()
const notifyClients = new Set<ServerResponse>()

const MAX_FILE_BYTES = 512 * 1024 * 1024 // 512 MB hard ceiling

interface AllowedPathRoot {
	path: string
	realPath: string
}

type AllowedPathResolution =
	| { kind: "allowed"; path: string }
	| { kind: "outside" }
	| { kind: "missing" }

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

function isWithinDirectory(root: string, candidate: string): boolean {
	const relative = path.relative(root, candidate)
	return (
		relative === "" ||
		(relative !== ".." &&
			!relative.startsWith(`..${path.sep}`) &&
			!path.isAbsolute(relative))
	)
}

function getAllowedPathRoots(): AllowedPathRoot[] {
	try {
		const resolvedRoot = path.resolve(getUploadDir())
		const realPath = fs.realpathSync(resolvedRoot)
		if (!fs.statSync(realPath).isDirectory()) return []
		// A configured root symlink deliberately shares its canonical target.
		return [{ path: resolvedRoot, realPath }]
	} catch {
		return []
	}
}

function resolveAllowedPath(
	requestedPath: string,
	roots: AllowedPathRoot[],
): AllowedPathResolution {
	const resolvedPath = path.resolve(requestedPath)
	let realPath: string
	try {
		realPath = fs.realpathSync(resolvedPath)
	} catch {
		return roots.some(
			(root) =>
				isWithinDirectory(root.path, resolvedPath) ||
				isWithinDirectory(root.realPath, resolvedPath),
		)
			? { kind: "missing" }
			: { kind: "outside" }
	}
	if (!roots.some((root) => isWithinDirectory(root.realPath, realPath))) {
		return { kind: "outside" }
	}
	return { kind: "allowed", path: realPath }
}

function getNonblockingReadFlags(): number {
	return (
		fs.constants.O_RDONLY |
		(fs.constants.O_NONBLOCK ?? 0) |
		(fs.constants.O_NOFOLLOW ?? 0)
	)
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
		const realUploadDir = fs.realpathSync(uploadDir)
		if (!fs.statSync(realUploadDir).isDirectory()) {
			throw new Error("Shared directory is unavailable")
		}
		// Normalize Windows slashes and extract safe basename
		const normalizedName = name.replace(/\\/g, "/")
		const safeName = path.basename(normalizedName)
		if (!safeName || safeName === "." || safeName === "..") {
			json(res, 400, { ok: false, error: "Invalid file name" })
			return
		}

		const id = randomUUID()
		const targetDir = path.join(realUploadDir, id)
		await fs.promises.mkdir(targetDir, { mode: 0o700 })
		const filePath = path.join(targetDir, safeName)
		const temporaryPath = path.join(targetDir, `.${randomUUID()}.upload`)
		try {
			// Exclusive temporary creation plus rename keeps each upload isolated.
			await fs.promises.writeFile(temporaryPath, data, {
				flag: "wx",
				mode: 0o600,
			})
			await fs.promises.rename(temporaryPath, filePath)
		} catch (err) {
			await fs.promises.rm(temporaryPath, { force: true }).catch(() => {})
			await fs.promises.rmdir(targetDir).catch(() => {})
			throw err
		}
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
		json(res, 400, { ok: false, error: "Failed to upload file" })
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
	const defaultDir = getUploadDir()
	const allowedRoots = getAllowedPathRoots()
	if (allowedRoots.length === 0) {
		json(res, 503, { error: "Shared directory is unavailable" })
		return
	}

	const requestedPath = reqPath === null ? defaultDir : reqPath
	const requestedResolution = resolveAllowedPath(requestedPath, allowedRoots)
	const defaultResolution = resolveAllowedPath(defaultDir, allowedRoots)
	let requestedIsDirectory = false
	if (requestedResolution.kind === "allowed") {
		try {
			requestedIsDirectory = fs.statSync(requestedResolution.path).isDirectory()
		} catch {}
	}
	if (reqPath !== null && requestedResolution.kind !== "allowed") {
		json(res, requestedResolution.kind === "outside" ? 403 : 404, {
			error: "Directory is unavailable",
		})
		return
	}
	if (reqPath !== null && !requestedIsDirectory) {
		json(res, 404, { error: "Directory is unavailable" })
		return
	}
	let targetPath =
		requestedResolution.kind === "allowed" && requestedIsDirectory
			? requestedResolution.path
			: defaultResolution.kind === "allowed"
				? defaultResolution.path
				: null

	try {
		if (!targetPath) {
			json(res, 503, { error: "Shared directory is unavailable" })
			return
		}
		const validatedTarget = resolveAllowedPath(targetPath, allowedRoots)
		if (validatedTarget.kind !== "allowed") {
			json(res, 503, { error: "Shared directory is unavailable" })
			return
		}
		targetPath = validatedTarget.path
		const listingStat = await fs.promises.stat(targetPath)
		if (!listingStat.isDirectory()) {
			json(res, 503, { error: "Shared directory is unavailable" })
			return
		}

		const entries = await fs.promises.readdir(targetPath, {
			withFileTypes: true,
		})
		const listingResolution = resolveAllowedPath(targetPath, allowedRoots)
		if (listingResolution.kind !== "allowed") {
			throw new Error("Shared directory changed during listing")
		}
		const afterListingStat = await fs.promises.stat(listingResolution.path)
		if (
			!afterListingStat.isDirectory() ||
			listingStat.dev !== afterListingStat.dev ||
			listingStat.ino !== afterListingStat.ino
		) {
			throw new Error("Shared directory changed during listing")
		}
		const items: DirectoryItem[] = []

		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue

			const fullPath = path.join(targetPath, entry.name)
			const safeEntryPath = resolveAllowedPath(fullPath, allowedRoots)
			if (safeEntryPath.kind !== "allowed") continue

			try {
				const entryStat = await fs.promises.stat(safeEntryPath.path)
				const verifiedEntryPath = resolveAllowedPath(fullPath, allowedRoots)
				if (verifiedEntryPath.kind !== "allowed") continue
				const verifiedStat = await fs.promises.stat(verifiedEntryPath.path)
				if (
					entryStat.dev !== verifiedStat.dev ||
					entryStat.ino !== verifiedStat.ino
				) {
					continue
				}
				const isDir = entryStat.isDirectory()
				items.push({
					name: entry.name,
					path: verifiedEntryPath.path,
					isDir,
					size: isDir ? 0 : entryStat.size,
					mimeType: isDir ? "directory" : getMimeType(entry.name),
					modifiedAt: entryStat.mtimeMs,
				})
			} catch {
				// Skip unreadable files/symlinks
			}
		}

		items.sort((a, b) => {
			if (a.isDir && !b.isDir) return -1
			if (!a.isDir && b.isDir) return 1
			return a.name.localeCompare(b.name)
		})

		const candidateParentPath = path.dirname(targetPath)
		const parentResolution = resolveAllowedPath(
			candidateParentPath,
			allowedRoots,
		)
		const parentPath =
			candidateParentPath !== targetPath && parentResolution.kind === "allowed"
				? parentResolution.path
				: null

		json(res, 200, {
			currentPath: targetPath,
			parentPath,
			items,
		})
	} catch (err) {
		logger.error(`File browse error: ${String(err)}`)
		json(res, 500, { error: "Failed to read shared directory" })
	}
}

/** GET /api/files/list  — list available files (no data) */
export function handleFileList(
	req: IncomingMessage,
	res: ServerResponse,
): void {
	if (!requireAuth(req, res)) return
	const roots = getAllowedPathRoots()
	const list = [...fileStore.values()]
		.filter((file) => {
			const resolved = resolveAllowedPath(file.diskPath, roots)
			if (resolved.kind !== "allowed") return false
			try {
				return fs.statSync(resolved.path).isFile()
			} catch {
				return false
			}
		})
		.map((f) => ({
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
export async function handleFileDownload(
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> {
	const url = parseRequestUrl(req)
	if (!url) {
		json(res, 400, { error: "Invalid request URL" })
		return
	}
	if (!requireAuth(req, res)) return
	const filePathParam = url.searchParams.get("path")
	const fileId = url.searchParams.get("fileId")

	if (filePathParam) {
		const roots = getAllowedPathRoots()
		if (roots.length === 0) {
			json(res, 503, { error: "Shared directory is unavailable" })
			return
		}
		const resolution = resolveAllowedPath(filePathParam, roots)
		if (resolution.kind === "outside") {
			json(res, 403, { error: "Path is outside the allowed directories" })
			return
		}
		if (resolution.kind === "missing") {
			json(res, 404, { error: "File not found" })
			return
		}
		const targetPath = resolution.path

		let fileHandle: Awaited<ReturnType<typeof fs.promises.open>>
		try {
			const initialStat = await fs.promises.stat(targetPath)
			if (!initialStat.isFile()) {
				json(res, 404, { error: "File not found" })
				return
			}
			fileHandle = await fs.promises.open(targetPath, getNonblockingReadFlags())
		} catch {
			json(res, 404, { error: "File not found" })
			return
		}
		let stat: fs.Stats
		try {
			stat = await fileHandle.stat()
		} catch {
			await fileHandle.close().catch(() => {})
			json(res, 404, { error: "File not found" })
			return
		}
		const finalResolution = resolveAllowedPath(targetPath, roots)
		let finalPathStat: fs.Stats | null = null
		if (finalResolution.kind === "allowed") {
			try {
				finalPathStat = await fs.promises.stat(finalResolution.path)
			} catch {}
		}
		if (
			!stat.isFile() ||
			finalResolution.kind !== "allowed" ||
			!finalPathStat?.isFile() ||
			stat.dev !== finalPathStat.dev ||
			stat.ino !== finalPathStat.ino
		) {
			await fileHandle.close().catch(() => {})
			if (finalResolution.kind === "outside") {
				json(res, 403, { error: "Path is outside the allowed directories" })
				return
			}
			json(res, 404, { error: "File not found" })
			return
		}
		const fileName = path.basename(targetPath)
		const mimeType = getMimeType(fileName)
		let readStream: fs.ReadStream
		try {
			readStream = fileHandle.createReadStream({ autoClose: true })
		} catch {
			await fileHandle.close().catch(() => {})
			json(res, 500, { error: "Failed to stream file" })
			return
		}
		res.writeHead(200, {
			"Content-Type": mimeType,
			"Content-Length": stat.size,
			"Content-Disposition": `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
		})
		res.on("close", () => readStream.destroy())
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

	const roots = getAllowedPathRoots()
	if (roots.length === 0) {
		json(res, 503, { error: "Shared directory is unavailable" })
		return
	}
	const resolution = resolveAllowedPath(file.diskPath, roots)
	if (resolution.kind !== "allowed") {
		json(res, resolution.kind === "outside" ? 403 : 404, {
			error: "File not found",
		})
		return
	}
	let fileHandle: Awaited<ReturnType<typeof fs.promises.open>>
	try {
		const before = await fs.promises.stat(resolution.path)
		if (!before.isFile()) throw new Error("Not a regular file")
		fileHandle = await fs.promises.open(
			resolution.path,
			getNonblockingReadFlags(),
		)
	} catch {
		json(res, 404, { error: "File not found on disk" })
		return
	}
	let stat: fs.Stats
	try {
		stat = await fileHandle.stat()
	} catch {
		await fileHandle.close().catch(() => {})
		json(res, 404, { error: "File not found on disk" })
		return
	}
	const currentPath = resolveAllowedPath(resolution.path, roots)
	let currentStat: fs.Stats | null = null
	if (currentPath.kind === "allowed") {
		try {
			currentStat = await fs.promises.stat(currentPath.path)
		} catch {}
	}
	if (
		!stat.isFile() ||
		currentPath.kind !== "allowed" ||
		!currentStat?.isFile() ||
		stat.dev !== currentStat.dev ||
		stat.ino !== currentStat.ino
	) {
		await fileHandle.close().catch(() => {})
		json(res, 404, { error: "File not found on disk" })
		return
	}
	let readStream: fs.ReadStream
	try {
		readStream = fileHandle.createReadStream({ autoClose: true })
	} catch {
		await fileHandle.close().catch(() => {})
		json(res, 500, { error: "Failed to stream file" })
		return
	}

	res.writeHead(200, {
		"Content-Type": file.mimeType,
		"Content-Length": stat.size,
		"Content-Disposition": `attachment; filename="${encodeURIComponent(file.name)}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
	})
	res.on("close", () => readStream.destroy())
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
	const roots = getAllowedPathRoots()
	const files = [...fileStore.values()]
		.filter((file) => {
			const resolved = resolveAllowedPath(file.diskPath, roots)
			if (resolved.kind !== "allowed") return false
			try {
				return fs.statSync(resolved.path).isFile()
			} catch {
				return false
			}
		})
		.map((f) => ({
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
