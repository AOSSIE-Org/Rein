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
	device: number
	inode: number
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
interface FileEventClient {
	pendingSnapshot: boolean
	queuedEvents: string[]
	keepAlive: ReturnType<typeof setInterval> | null
}

const notifyClients = new Map<ServerResponse, FileEventClient>()
const MAX_QUEUED_FILE_EVENTS = 1024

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

function getSafeMimeType(value: string, fileName: string): string {
	const mimeType = value.trim()
	return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(mimeType)
		? mimeType
		: getMimeType(fileName)
}

function isWithinDirectory(root: string, candidate: string): boolean {
	const resolvedRoot = path.resolve(root)
	const resolvedCandidate = path.resolve(candidate)
	const rootParts = path.parse(resolvedRoot)
	const candidateParts = path.parse(resolvedCandidate)
	const normalizeRoot = (value: string) =>
		process.platform === "win32" ? value.toLowerCase() : value
	if (normalizeRoot(rootParts.root) !== normalizeRoot(candidateParts.root)) {
		return false
	}
	const components = (value: string, rootPath: string) =>
		value
			.slice(rootPath.length)
			.split(/[\\/]+/)
			.filter(Boolean)
	const rootComponents = components(resolvedRoot, rootParts.root)
	const candidateComponents = components(resolvedCandidate, candidateParts.root)
	return (
		candidateComponents.length >= rootComponents.length &&
		rootComponents.every(
			(component, index) => candidateComponents[index] === component,
		)
	)
}

async function getAllowedPathRoots(): Promise<AllowedPathRoot[]> {
	try {
		const resolvedRoot = path.resolve(getUploadDir())
		const realPath = await fs.promises.realpath(resolvedRoot)
		const rootStat = await fs.promises.stat(realPath)
		if (!rootStat.isDirectory()) return []
		// A configured root symlink deliberately shares its canonical target.
		return [{ path: resolvedRoot, realPath }]
	} catch {
		return []
	}
}

async function resolveAllowedPath(
	requestedPath: string,
	roots: AllowedPathRoot[],
): Promise<AllowedPathResolution> {
	const resolvedPath = path.resolve(requestedPath)
	const volumeRoot = (value: string) => path.parse(value).root
	const normalizeVolume = (value: string) =>
		process.platform === "win32" ? value.toLowerCase() : value
	if (
		!roots.some(
			(root) =>
				normalizeVolume(volumeRoot(root.path)) ===
					normalizeVolume(volumeRoot(resolvedPath)) ||
				normalizeVolume(volumeRoot(root.realPath)) ===
					normalizeVolume(volumeRoot(resolvedPath)),
		)
	) {
		return { kind: "outside" }
	}
	let realPath: string
	try {
		realPath = await fs.promises.realpath(resolvedPath)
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

async function getVisibleUploadedFiles(): Promise<SharedFile[]> {
	const roots = await getAllowedPathRoots()
	if (roots.length === 0) return []
	const uploadedFiles = [...fileStore.values()]
	const visible: Array<SharedFile | null> = Array(uploadedFiles.length).fill(
		null,
	)
	let nextIndex = 0
	const workerCount = Math.min(16, uploadedFiles.length)
	await Promise.all(
		Array.from({ length: workerCount }, async () => {
			while (nextIndex < uploadedFiles.length) {
				const index = nextIndex++
				const file = uploadedFiles[index]
				const resolved = await resolveAllowedPath(file.diskPath, roots)
				if (resolved.kind !== "allowed") continue
				try {
					const stat = await fs.promises.stat(resolved.path)
					if (stat.isFile()) visible[index] = file
				} catch {}
			}
		}),
	)
	const currentRoots = await getAllowedPathRoots()
	if (!sameAllowedRoots(currentRoots, roots)) {
		return []
	}
	return visible.filter((file): file is SharedFile => file !== null)
}

function sameAllowedRoots(
	left: AllowedPathRoot[],
	right: AllowedPathRoot[],
): boolean {
	return (
		left.length === right.length &&
		left.every(
			(root, index) =>
				root.path === right[index].path &&
				root.realPath === right[index].realPath,
		)
	)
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
	for (const [res, client] of notifyClients) {
		if (client.pendingSnapshot) {
			if (client.queuedEvents.length >= MAX_QUEUED_FILE_EVENTS) {
				try {
					res.end()
				} catch {}
				removeFileEventClient(res, client)
				continue
			}
			client.queuedEvents.push(payload)
			continue
		}
		try {
			if (!res.write(payload)) {
				res.end()
				removeFileEventClient(res, client)
			}
		} catch {
			removeFileEventClient(res, client)
		}
	}
}

function removeFileEventClient(
	res: ServerResponse,
	client: FileEventClient,
): void {
	if (client.keepAlive) clearInterval(client.keepAlive)
	client.keepAlive = null
	notifyClients.delete(res)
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
		const { name, mimeType: uploadedMimeType, data } = await parseMultipart(req)

		const uploadDir = getUploadDir()
		const realUploadDir = await fs.promises.realpath(uploadDir)
		if (!(await fs.promises.stat(realUploadDir)).isDirectory()) {
			throw new Error("Shared directory is unavailable")
		}
		// Normalize Windows slashes and extract safe basename
		const normalizedName = name.replace(/\\/g, "/")
		const safeName = path.basename(normalizedName)
		if (!safeName || safeName === "." || safeName === "..") {
			json(res, 400, { ok: false, error: "Invalid file name" })
			return
		}
		const mimeType = getSafeMimeType(uploadedMimeType, safeName)

		const id = randomUUID()
		const targetDir = path.join(realUploadDir, id)
		await fs.promises.mkdir(targetDir, { mode: 0o700 })
		const filePath = path.join(targetDir, safeName)
		const temporaryPath = path.join(targetDir, `.${randomUUID()}.upload`)
		let uploadedStat: fs.Stats
		try {
			// Exclusive temporary creation plus rename keeps each upload isolated.
			await fs.promises.writeFile(temporaryPath, data, {
				flag: "wx",
				mode: 0o600,
			})
			await fs.promises.rename(temporaryPath, filePath)
			uploadedStat = await fs.promises.stat(filePath)
		} catch (err) {
			await fs.promises.rm(temporaryPath, { force: true }).catch(() => {})
			await fs.promises.unlink(filePath).catch(() => {})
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
			device: uploadedStat.dev,
			inode: uploadedStat.ino,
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
	const allowedRoots = await getAllowedPathRoots()
	if (allowedRoots.length === 0) {
		json(res, 503, { error: "Shared directory is unavailable" })
		return
	}

	const requestedPath = reqPath === null ? defaultDir : reqPath
	const requestedResolution = await resolveAllowedPath(
		requestedPath,
		allowedRoots,
	)
	const defaultResolution = await resolveAllowedPath(defaultDir, allowedRoots)
	let requestedIsDirectory = false
	if (requestedResolution.kind === "allowed") {
		try {
			requestedIsDirectory = (
				await fs.promises.stat(requestedResolution.path)
			).isDirectory()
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
		const validatedTarget = await resolveAllowedPath(targetPath, allowedRoots)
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
		const listingResolution = await resolveAllowedPath(targetPath, allowedRoots)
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
		const currentRoots = await getAllowedPathRoots()
		if (!sameAllowedRoots(currentRoots, allowedRoots)) {
			throw new Error("Shared directory changed during listing")
		}
		const items: DirectoryItem[] = []

		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue

			const fullPath = path.join(targetPath, entry.name)
			const safeEntryPath = await resolveAllowedPath(fullPath, allowedRoots)
			if (safeEntryPath.kind !== "allowed") continue

			try {
				const entryStat = await fs.promises.stat(safeEntryPath.path)
				const verifiedEntryPath = await resolveAllowedPath(
					fullPath,
					allowedRoots,
				)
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
		if (!sameAllowedRoots(await getAllowedPathRoots(), allowedRoots)) {
			throw new Error("Shared directory changed during listing")
		}

		const candidateParentPath = path.dirname(targetPath)
		const parentResolution = await resolveAllowedPath(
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
export async function handleFileList(
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> {
	if (!requireAuth(req, res)) return
	const list = (await getVisibleUploadedFiles()).map((f) => ({
		id: f.id,
		name: f.name,
		size: f.size,
		mimeType: f.mimeType,
		uploadedAt: f.uploadedAt,
		uploadedBy: f.uploadedBy,
	}))
	json(res, 200, { files: list })
}

async function streamValidatedFile(
	targetPath: string,
	fileName: string,
	mimeType: string,
	res: ServerResponse,
): Promise<void> {
	if (res.destroyed || res.writableEnded) return

	let disconnected = false
	let failureStatus = 404
	let failureMessage = "File not found on disk"
	let fileHandle: Awaited<ReturnType<typeof fs.promises.open>> | null = null
	let readStream: fs.ReadStream | null = null
	const onResponseClose = () => {
		disconnected = true
		if (readStream) readStream.destroy()
		else if (fileHandle) void fileHandle.close().catch(() => {})
	}
	res.once("close", onResponseClose)
	const canRespond = () => !disconnected && !res.destroyed && !res.writableEnded
	const respond = (status: number, error: string) => {
		if (canRespond() && !res.headersSent) json(res, status, { error })
	}

	try {
		const initialStat = await fs.promises.stat(targetPath)
		if (!canRespond()) return
		if (!initialStat.isFile()) {
			respond(404, "File not found")
			return
		}

		fileHandle = await fs.promises.open(targetPath, getNonblockingReadFlags())
		if (!canRespond()) {
			await fileHandle.close().catch(() => {})
			return
		}
		const openedStat = await fileHandle.stat()
		if (!canRespond()) {
			await fileHandle.close().catch(() => {})
			return
		}

		const currentRoots = await getAllowedPathRoots()
		if (currentRoots.length === 0) {
			await fileHandle.close().catch(() => {})
			respond(503, "Shared directory is unavailable")
			return
		}
		const currentPath = await resolveAllowedPath(targetPath, currentRoots)
		let currentStat: fs.Stats | null = null
		if (currentPath.kind === "allowed") {
			try {
				currentStat = await fs.promises.stat(currentPath.path)
			} catch {}
		}
		if (!canRespond()) {
			await fileHandle.close().catch(() => {})
			return
		}
		if (
			!openedStat.isFile() ||
			currentPath.kind !== "allowed" ||
			!currentStat?.isFile() ||
			openedStat.dev !== currentStat.dev ||
			openedStat.ino !== currentStat.ino
		) {
			await fileHandle.close().catch(() => {})
			respond(
				currentPath.kind === "outside" ? 403 : 404,
				currentPath.kind === "outside"
					? "Path is outside the allowed directories"
					: "File not found",
			)
			return
		}

		failureStatus = 500
		failureMessage = "Failed to stream file"
		readStream = fileHandle.createReadStream({ autoClose: true })
		if (!canRespond()) {
			readStream.destroy()
			return
		}
		res.writeHead(200, {
			"Content-Type": getSafeMimeType(mimeType, fileName),
			"X-Content-Type-Options": "nosniff",
			"Content-Length": openedStat.size,
			"Content-Disposition": `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
		})
		readStream.on("error", (error) => {
			logger.error(`Download stream error for ${targetPath}: ${error}`)
			if (!res.destroyed && !res.headersSent) {
				json(res, 500, { error: "Failed to stream file" })
			} else if (!res.destroyed) {
				res.destroy()
			}
		})
		readStream.pipe(res)
		logger.info(`File downloaded: ${targetPath}`)
	} catch (error) {
		readStream?.destroy()
		if (!readStream && fileHandle) await fileHandle.close().catch(() => {})
		if (canRespond()) {
			logger.error(`Download setup error for ${targetPath}: ${String(error)}`)
			if (res.headersSent) res.destroy()
			else respond(failureStatus, failureMessage)
		}
	}
}

/** GET /api/files/download?path=<filePath> OR ?fileId=<id>  — stream file bytes */
export async function handleFileDownload(
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> {
	if (res.destroyed || res.writableEnded) return
	let disconnected = false
	res.once("close", () => {
		disconnected = true
	})
	const url = parseRequestUrl(req)
	if (!url) {
		json(res, 400, { error: "Invalid request URL" })
		return
	}
	if (!requireAuth(req, res)) return
	const filePathParam = url.searchParams.get("path")
	const fileId = url.searchParams.get("fileId")

	if (filePathParam) {
		const roots = await getAllowedPathRoots()
		if (disconnected || res.destroyed) return
		if (roots.length === 0) {
			json(res, 503, { error: "Shared directory is unavailable" })
			return
		}
		const resolution = await resolveAllowedPath(filePathParam, roots)
		if (disconnected || res.destroyed) return
		if (resolution.kind === "outside") {
			json(res, 403, { error: "Path is outside the allowed directories" })
			return
		}
		if (resolution.kind === "missing") {
			json(res, 404, { error: "File not found" })
			return
		}
		const targetPath = resolution.path
		const fileName = path.basename(targetPath)
		await streamValidatedFile(targetPath, fileName, getMimeType(fileName), res)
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

	const roots = await getAllowedPathRoots()
	if (disconnected || res.destroyed) return
	if (roots.length === 0) {
		json(res, 503, { error: "Shared directory is unavailable" })
		return
	}
	const resolution = await resolveAllowedPath(file.diskPath, roots)
	if (disconnected || res.destroyed) return
	if (resolution.kind !== "allowed") {
		json(res, resolution.kind === "outside" ? 403 : 404, {
			error: "File not found",
		})
		return
	}
	await streamValidatedFile(resolution.path, file.name, file.mimeType, res)
}

/** DELETE /api/files?fileId=<id>  — remove a file */
export async function handleFileDelete(
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> {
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
	const file = fileStore.get(fileId)
	if (!file) {
		json(res, 404, { error: "File not found" })
		return
	}
	const activeRoots = await getAllowedPathRoots()
	const resolution = await resolveAllowedPath(file.diskPath, activeRoots)
	if (resolution.kind === "allowed") {
		try {
			const stat = await fs.promises.lstat(file.diskPath)
			if (
				stat.isFile() &&
				stat.dev === file.device &&
				stat.ino === file.inode
			) {
				await fs.promises.unlink(file.diskPath)
				await fs.promises.rmdir(path.dirname(file.diskPath)).catch(() => {})
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				json(res, 500, { error: "Failed to delete shared file" })
				return
			}
		}
	}
	fileStore.delete(fileId)
	broadcastFileEvent({ type: "file-deleted", fileId })
	json(res, 200, { ok: true })
}

/** GET /api/files/events  — SSE stream for file share notifications */
export async function handleFileEvents(
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> {
	if (!requireAuth(req, res)) return

	res.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
		"X-Accel-Buffering": "no",
	})
	res.write(": connected\n\n")
	const client: FileEventClient = {
		pendingSnapshot: true,
		queuedEvents: [],
		keepAlive: null,
	}
	notifyClients.set(res, client)
	const cleanup = () => {
		removeFileEventClient(res, client)
	}
	res.on("close", cleanup)
	res.on("error", cleanup)
	client.keepAlive = setInterval(() => {
		try {
			if (!res.write(": keep-alive\n\n")) {
				res.end()
				cleanup()
			}
		} catch {
			cleanup()
		}
	}, 15_000)

	// Queue live updates while the async snapshot is built to preserve ordering.
	const files = (await getVisibleUploadedFiles()).map((f) => ({
		fileId: f.id,
		name: f.name,
		size: f.size,
		mimeType: f.mimeType,
		uploadedAt: f.uploadedAt,
		uploadedBy: f.uploadedBy,
	}))
	if (!notifyClients.has(res) || res.destroyed || res.writableEnded) return
	try {
		if (
			!res.write(`data: ${JSON.stringify({ type: "snapshot", files })}\n\n`)
		) {
			res.end()
			cleanup()
			return
		}
	} catch {
		// End the stream so the client reconnects instead of waiting on one
		// that never gets the snapshot or later events.
		res.end()
		cleanup()
		return
	}
	client.pendingSnapshot = false
	for (const event of client.queuedEvents) {
		try {
			if (!res.write(event)) {
				res.end()
				cleanup()
				return
			}
		} catch {
			cleanup()
			return
		}
	}
	client.queuedEvents = []
}
