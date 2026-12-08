import type { IncomingMessage, ServerResponse } from "node:http"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
	getAuthenticatedClientId,
	json,
	parseRequestUrl,
	requireAuth,
} from "../utils.ts"
import logger from "../../../utils/logger.ts"
import {
	getUploadDir,
	withServerConfigLock,
} from "../../../utils/configHelper.ts"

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
	drainWaiter: ((drained: boolean) => void) | null
}

const notifyClients = new Map<ServerResponse, FileEventClient>()
const MAX_QUEUED_FILE_EVENTS = 1024

const MAX_FILE_BYTES = 512 * 1024 * 1024 // 512 MB hard ceiling
const DEFAULT_AGGREGATE_UPLOAD_QUOTA_BYTES = 10 * 1024 * 1024 * 1024
const MAX_MULTIPART_HEADER_BYTES = 16 * 1024
const MAX_MULTIPART_OVERHEAD_BYTES = 64 * 1024
const MAX_CONCURRENT_UPLOADS = 4
const MAX_CONCURRENT_UPLOADS_PER_CLIENT = 2

let activeUploadCount = 0
const activeUploadsByClient = new Map<string, number>()

interface UploadQuotaState {
	persistedBytes: number
	reservedBytes: number
	activeDirectories: Set<string>
}

interface UploadQuotaReservation {
	rootPath: string
	directoryPath: string
	bytes: number
	released: boolean
}

const uploadQuotaStates = new Map<string, UploadQuotaState>()
const uploadQuotaLocks = new Map<string, Promise<void>>()

interface AllowedPathRoot {
	path: string
	realPath: string
}

type AllowedPathResolution =
	| { kind: "allowed"; path: string }
	| { kind: "outside" }
	| { kind: "missing" }

class PayloadTooLargeError extends Error {
	constructor(maxBytes = MAX_FILE_BYTES) {
		super(`File exceeds ${maxBytes / (1024 * 1024)} MB limit`)
		this.name = "PayloadTooLargeError"
	}
}

class InvalidMultipartError extends Error {
	constructor(message: string) {
		super(message)
		this.name = "InvalidMultipartError"
	}
}

class AggregateQuotaExceededError extends Error {
	constructor() {
		super("Shared upload storage quota exceeded")
		this.name = "AggregateQuotaExceededError"
	}
}

class UploadQuotaUnavailableError extends Error {
	constructor() {
		super("Unable to determine shared storage usage")
		this.name = "UploadQuotaUnavailableError"
	}
}

class UploadRootChangedError extends Error {
	constructor() {
		super("Shared directory changed during upload")
		this.name = "UploadRootChangedError"
	}
}

function getAggregateUploadQuotaBytes(override?: number): number {
	if (override !== undefined) {
		if (!Number.isSafeInteger(override) || override < 0) {
			throw new Error("Invalid aggregate upload quota")
		}
		return override
	}
	const configured = process.env.REIN_UPLOAD_QUOTA_BYTES
	if (configured === undefined) return DEFAULT_AGGREGATE_UPLOAD_QUOTA_BYTES
	if (!/^\d+$/.test(configured))
		throw new Error("Invalid REIN_UPLOAD_QUOTA_BYTES")
	const parsed = Number(configured)
	if (!Number.isSafeInteger(parsed) || parsed <= 0) {
		throw new Error("Invalid REIN_UPLOAD_QUOTA_BYTES")
	}
	return parsed
}

function getUploadQuotaState(rootPath: string): UploadQuotaState {
	let state = uploadQuotaStates.get(rootPath)
	if (!state) {
		state = {
			persistedBytes: 0,
			reservedBytes: 0,
			activeDirectories: new Set(),
		}
		uploadQuotaStates.set(rootPath, state)
	}
	return state
}

async function withUploadQuotaLock<T>(
	rootPath: string,
	operation: () => Promise<T> | T,
): Promise<T> {
	const previous = uploadQuotaLocks.get(rootPath) ?? Promise.resolve()
	let unlock = () => {}
	const current = new Promise<void>((resolve) => {
		unlock = resolve
	})
	uploadQuotaLocks.set(rootPath, current)
	await previous
	try {
		return await operation()
	} finally {
		unlock()
		if (uploadQuotaLocks.get(rootPath) === current) {
			uploadQuotaLocks.delete(rootPath)
		}
	}
}

async function measureRegularFileBytes(
	rootPath: string,
	excludedDirectories: Set<string>,
): Promise<number> {
	const pendingDirectories = [rootPath]
	let totalBytes = 0
	while (pendingDirectories.length > 0) {
		const directoryPath = pendingDirectories.pop()
		if (!directoryPath || excludedDirectories.has(directoryPath)) continue
		const directory = await fs.promises.opendir(directoryPath)
		for await (const entry of directory) {
			const entryPath = path.join(directoryPath, entry.name)
			if (excludedDirectories.has(entryPath)) continue
			const stats = await fs.promises.lstat(entryPath)
			if (stats.isSymbolicLink()) continue
			if (stats.isDirectory()) pendingDirectories.push(entryPath)
			else if (stats.isFile()) totalBytes += stats.size
		}
	}
	return totalBytes
}

async function reserveUploadQuota(
	rootPath: string,
	directoryPath: string,
	aggregateLimit: number,
): Promise<UploadQuotaReservation> {
	return withUploadQuotaLock(rootPath, async () => {
		const state = getUploadQuotaState(rootPath)
		try {
			state.persistedBytes = await measureRegularFileBytes(
				rootPath,
				state.activeDirectories,
			)
		} catch {
			throw new UploadQuotaUnavailableError()
		}
		if (state.persistedBytes + state.reservedBytes > aggregateLimit) {
			throw new AggregateQuotaExceededError()
		}
		const reservation: UploadQuotaReservation = {
			rootPath,
			directoryPath,
			bytes: 0,
			released: false,
		}
		return reservation
	})
}

async function registerUploadDirectory(
	reservation: UploadQuotaReservation,
): Promise<void> {
	await withUploadQuotaLock(reservation.rootPath, () => {
		if (reservation.released) throw new UploadQuotaUnavailableError()
		getUploadQuotaState(reservation.rootPath).activeDirectories.add(
			reservation.directoryPath,
		)
	})
}

function reserveUploadBytes(
	reservation: UploadQuotaReservation,
	byteCount: number,
	aggregateLimit: number,
): void {
	const state = uploadQuotaStates.get(reservation.rootPath)
	if (!state || reservation.released) {
		throw new UploadQuotaUnavailableError()
	}
	if (state.persistedBytes + state.reservedBytes + byteCount > aggregateLimit) {
		throw new AggregateQuotaExceededError()
	}
	state.reservedBytes += byteCount
	reservation.bytes += byteCount
}

async function releaseUploadQuota(
	reservation: UploadQuotaReservation,
): Promise<void> {
	await withUploadQuotaLock(reservation.rootPath, () => {
		if (reservation.released) return
		const state = uploadQuotaStates.get(reservation.rootPath)
		if (state) {
			state.reservedBytes = Math.max(0, state.reservedBytes - reservation.bytes)
			state.activeDirectories.delete(reservation.directoryPath)
		}
		reservation.released = true
	})
}

function acquireUploadSlot(clientId: string | null): (() => void) | null {
	if (activeUploadCount >= MAX_CONCURRENT_UPLOADS) return null
	const clientCount = clientId ? (activeUploadsByClient.get(clientId) ?? 0) : 0
	if (clientId && clientCount >= MAX_CONCURRENT_UPLOADS_PER_CLIENT) return null

	activeUploadCount += 1
	if (clientId) activeUploadsByClient.set(clientId, clientCount + 1)

	let released = false
	return () => {
		if (released) return
		released = true
		activeUploadCount -= 1
		if (!clientId) return
		const remaining = (activeUploadsByClient.get(clientId) ?? 1) - 1
		if (remaining === 0) activeUploadsByClient.delete(clientId)
		else activeUploadsByClient.set(clientId, remaining)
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
		value.slice(rootPath.length).split(path.sep).filter(Boolean)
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
					if (
						stat.isFile() &&
						stat.dev === file.device &&
						stat.ino === file.inode
					) {
						visible[index] = file
					}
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
			queueFileEvent(res, client, payload)
			continue
		}
		try {
			if (!res.write(payload)) {
				client.pendingSnapshot = true
				void flushQueuedFileEvents(res, client, true)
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
	client.drainWaiter?.(false)
	notifyClients.delete(res)
}

function waitForFileEventDrain(
	res: ServerResponse,
	client: FileEventClient,
): Promise<boolean> {
	return new Promise((resolve) => {
		const finish = (drained: boolean) => {
			res.removeListener("drain", onDrain)
			res.removeListener("close", onClose)
			res.removeListener("error", onError)
			if (client.drainWaiter === finish) client.drainWaiter = null
			resolve(drained)
		}
		const onDrain = () => finish(true)
		const onClose = () => {
			removeFileEventClient(res, client)
			finish(false)
		}
		const onError = () => {
			removeFileEventClient(res, client)
			finish(false)
		}
		client.drainWaiter = finish
		res.once("drain", onDrain)
		res.once("close", onClose)
		res.once("error", onError)
	})
}

function queueFileEvent(
	res: ServerResponse,
	client: FileEventClient,
	payload: string,
): boolean {
	if (client.queuedEvents.length >= MAX_QUEUED_FILE_EVENTS) {
		try {
			res.end()
		} catch {}
		removeFileEventClient(res, client)
		return false
	}
	client.queuedEvents.push(payload)
	return true
}

async function flushQueuedFileEvents(
	res: ServerResponse,
	client: FileEventClient,
	waitForInitialDrain: boolean,
): Promise<void> {
	try {
		if (waitForInitialDrain) {
			if (!(await waitForFileEventDrain(res, client))) return
		}
		while (notifyClients.has(res) && !res.destroyed && !res.writableEnded) {
			const event = client.queuedEvents.shift()
			if (event === undefined) {
				client.pendingSnapshot = false
				return
			}
			if (!res.write(event)) {
				if (!(await waitForFileEventDrain(res, client))) return
			}
		}
	} catch {
		try {
			res.end()
		} catch {}
		removeFileEventClient(res, client)
	}
}

function getMultipartBoundary(
	req: IncomingMessage,
	maxFileBytes: number,
): string {
	const contentType = req.headers["content-type"] ?? ""
	if (!/^multipart\/form-data\s*;/i.test(contentType)) {
		throw new InvalidMultipartError("Expected multipart/form-data")
	}
	const boundaryMatch = contentType.match(
		/\bboundary\s*=\s*(?:"([^"]+)"|([^;"\s]+))/i,
	)
	const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2]
	const hasInvalidBoundaryCharacter =
		boundary !== undefined &&
		[...boundary].some((character) => {
			const code = character.charCodeAt(0)
			return code < 0x20 || code === 0x7f
		})
	if (
		!boundary ||
		boundary.length > 70 ||
		hasInvalidBoundaryCharacter ||
		boundary.endsWith(" ")
	) {
		throw new InvalidMultipartError("Invalid multipart boundary")
	}

	const declaredLength = Number(req.headers["content-length"])
	if (
		Number.isFinite(declaredLength) &&
		declaredLength > maxFileBytes + MAX_MULTIPART_OVERHEAD_BYTES
	) {
		throw new PayloadTooLargeError(maxFileBytes)
	}
	return boundary
}

class MultipartReader {
	private readonly iterator: AsyncIterator<Buffer | string>
	private pending: Buffer = Buffer.alloc(0)
	private ended = false

	constructor(req: IncomingMessage) {
		this.iterator = req[Symbol.asyncIterator]()
	}

	private async fill(minimumBytes: number): Promise<void> {
		while (this.pending.length < minimumBytes && !this.ended) {
			const next = await this.iterator.next()
			if (next.done) {
				this.ended = true
				break
			}
			const chunk = Buffer.isBuffer(next.value)
				? next.value
				: Buffer.from(next.value)
			if (chunk.length > 0) {
				this.pending =
					this.pending.length === 0
						? chunk
						: Buffer.concat([this.pending, chunk])
			}
		}
	}

	private consume(length: number): Buffer {
		const consumed = this.pending.subarray(0, length)
		this.pending = this.pending.subarray(length)
		return consumed
	}

	private async closingDelimiterLineEnd(
		startIndex: number,
	): Promise<number | null> {
		let cursor = startIndex
		while (true) {
			await this.fill(cursor + 1)
			if (this.pending.length <= cursor) {
				return this.ended ? cursor : null
			}
			const character = this.pending[cursor]
			if (character === 0x20 || character === 0x09) {
				cursor += 1
				if (cursor - startIndex > MAX_MULTIPART_HEADER_BYTES) return null
				continue
			}
			if (character === 0x0d) {
				await this.fill(cursor + 2)
				if (
					this.pending.length >= cursor + 2 &&
					this.pending[cursor + 1] === 0x0a
				) {
					return cursor + 2
				}
			}
			return null
		}
	}

	async expect(value: Buffer): Promise<void> {
		await this.fill(value.length)
		if (
			this.pending.length < value.length ||
			!this.pending.subarray(0, value.length).equals(value)
		) {
			throw new InvalidMultipartError("Malformed multipart opening boundary")
		}
		this.consume(value.length)
	}

	async readUntil(delimiter: Buffer, maximumBytes: number): Promise<Buffer> {
		const chunks: Buffer[] = []
		let totalBytes = 0
		while (true) {
			await this.fill(delimiter.length)
			const delimiterIndex = this.pending.indexOf(delimiter)
			if (delimiterIndex >= 0) {
				if (totalBytes + delimiterIndex > maximumBytes) {
					throw new InvalidMultipartError("Multipart headers are too large")
				}
				if (delimiterIndex > 0) chunks.push(this.consume(delimiterIndex))
				this.consume(delimiter.length)
				return Buffer.concat(chunks, totalBytes + delimiterIndex)
			}
			if (this.ended) {
				throw new InvalidMultipartError("Incomplete multipart headers")
			}
			const safeLength = Math.max(0, this.pending.length - delimiter.length + 1)
			if (safeLength > 0) {
				totalBytes += safeLength
				if (totalBytes > maximumBytes) {
					throw new InvalidMultipartError("Multipart headers are too large")
				}
				chunks.push(this.consume(safeLength))
			}
		}
	}

	async copyFileUntilBoundary(
		marker: Buffer,
		write: (chunk: Buffer) => Promise<void>,
		maxFileBytes: number,
	): Promise<{ kind: "closing" | "next-part"; size: number }> {
		let size = 0
		const writeBytes = async (chunk: Buffer): Promise<void> => {
			if (chunk.length === 0) return
			size += chunk.length
			if (size > maxFileBytes) throw new PayloadTooLargeError(maxFileBytes)
			await write(chunk)
		}

		while (true) {
			const markerIndex = this.pending.indexOf(marker)
			if (markerIndex >= 0) {
				await this.fill(markerIndex + marker.length + 2)
				if (this.pending.length >= markerIndex + marker.length + 2) {
					const suffix = this.pending.subarray(
						markerIndex + marker.length,
						markerIndex + marker.length + 2,
					)
					const isNextPart = suffix.equals(Buffer.from("\r\n"))
					const closingLineEnd = suffix.equals(Buffer.from("--"))
						? await this.closingDelimiterLineEnd(
								markerIndex + marker.length + 2,
							)
						: null
					if (isNextPart || closingLineEnd !== null) {
						await writeBytes(this.pending.subarray(0, markerIndex))
						this.consume(closingLineEnd ?? markerIndex + marker.length + 2)
						return {
							kind: isNextPart ? "next-part" : "closing",
							size,
						}
					}
				}
				// This only resembles a delimiter; preserve it as file data.
				await writeBytes(this.pending.subarray(0, markerIndex + 1))
				this.consume(markerIndex + 1)
				continue
			}
			if (this.ended) {
				await writeBytes(this.consume(this.pending.length))
				throw new InvalidMultipartError("Missing multipart closing boundary")
			}
			const maximumSuffixLength = Math.min(
				this.pending.length,
				marker.length - 1,
			)
			let possibleMarkerPrefixLength = 0
			for (let length = maximumSuffixLength; length > 0; length -= 1) {
				if (
					this.pending
						.subarray(this.pending.length - length)
						.equals(marker.subarray(0, length))
				) {
					possibleMarkerPrefixLength = length
					break
				}
			}
			const safeLength = this.pending.length - possibleMarkerPrefixLength
			if (safeLength > 0) {
				await writeBytes(this.consume(safeLength))
				continue
			}
			await this.fill(this.pending.length + 1)
		}
	}

	async finish(): Promise<void> {
		await this.fill(2)
		if (this.pending.subarray(0, 2).equals(Buffer.from("\r\n"))) {
			this.consume(2)
		}
		if (this.pending.length > 0) {
			throw new InvalidMultipartError("Unexpected multipart epilogue")
		}
		while (!this.ended) {
			const next = await this.iterator.next()
			if (next.done) {
				this.ended = true
				break
			}
			if (next.value.length > 0) {
				throw new InvalidMultipartError("Unexpected multipart epilogue")
			}
		}
	}
}

interface StreamedMultipartFile {
	name: string
	mimeType: string
	size: number
}

async function parseMultipartToFile(
	req: IncomingMessage,
	boundary: string,
	write: (chunk: Buffer) => Promise<void>,
	maxFileBytes: number,
): Promise<StreamedMultipartFile> {
	const reader = new MultipartReader(req)
	await reader.expect(Buffer.from(`--${boundary}\r\n`))
	const headerBlock = (
		await reader.readUntil(Buffer.from("\r\n\r\n"), MAX_MULTIPART_HEADER_BYTES)
	).toString("latin1")
	const headers = new Map<string, string>()
	for (const line of headerBlock.split("\r\n")) {
		const separator = line.indexOf(":")
		if (separator <= 0) {
			throw new InvalidMultipartError("Malformed multipart header")
		}
		const headerName = line.slice(0, separator).trim().toLowerCase()
		const headerValue = line.slice(separator + 1).trim()
		if (
			!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(headerName) ||
			headers.has(headerName)
		) {
			throw new InvalidMultipartError("Duplicate or invalid multipart header")
		}
		headers.set(headerName, headerValue)
	}
	const disposition = headers.get("content-disposition")
	if (!disposition) {
		throw new InvalidMultipartError("Missing multipart disposition")
	}
	const nameMatch = disposition.match(/filename="([^"]+)"/)
	const name = nameMatch ? nameMatch[1] : "file"
	const mimeType = headers.get("content-type") ?? "application/octet-stream"
	const fileBody = await reader.copyFileUntilBoundary(
		Buffer.from(`\r\n--${boundary}`),
		write,
		maxFileBytes,
	)
	if (fileBody.kind !== "closing") {
		throw new InvalidMultipartError("Only one uploaded file is supported")
	}
	await reader.finish()
	return { name, mimeType, size: fileBody.size }
}

// ---------------------------------------------------------------------------
// Public route handlers
// ---------------------------------------------------------------------------

/** POST /api/files/upload  — upload a file to host upload folder & broadcast notification */
export async function handleFileUpload(
	req: IncomingMessage,
	res: ServerResponse,
	uploadedBy: string,
	options: { maxFileBytes?: number; maxAggregateBytes?: number } = {},
): Promise<void> {
	if (!requireAuth(req, res)) return
	const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES
	let aggregateLimit: number
	try {
		aggregateLimit = getAggregateUploadQuotaBytes(options.maxAggregateBytes)
	} catch {
		res.setHeader("Connection", "close")
		res.shouldKeepAlive = false
		json(res, 500, { ok: false, error: "Invalid upload quota configuration" })
		return
	}
	let boundary: string
	try {
		boundary = getMultipartBoundary(req, maxFileBytes)
	} catch (error) {
		res.setHeader("Connection", "close")
		res.shouldKeepAlive = false
		if (error instanceof PayloadTooLargeError) {
			json(res, 413, { ok: false, error: error.message })
		} else {
			json(res, 400, { ok: false, error: "Invalid multipart upload" })
		}
		return
	}

	const clientId = getAuthenticatedClientId(req)
	const releaseUploadSlot = acquireUploadSlot(clientId)
	if (!releaseUploadSlot) {
		res.setHeader("Connection", "close")
		res.shouldKeepAlive = false
		res.setHeader("Retry-After", "1")
		json(res, 429, { ok: false, error: "Too many concurrent uploads" })
		return
	}

	let targetDir: string | null = null
	let ownsTargetDir = false
	let temporaryPath: string | null = null
	let completedPath: string | null = null
	let quotaReservation: UploadQuotaReservation | null = null
	let fileHandle: Awaited<ReturnType<typeof fs.promises.open>> | null = null
	let published = false
	try {
		const uploadDir = getUploadDir()
		const resolvedUploadRoot = await fs.promises.realpath(uploadDir)
		if (!(await fs.promises.stat(resolvedUploadRoot)).isDirectory()) {
			throw new Error("Shared directory is unavailable")
		}

		const id = randomUUID()
		const uploadTargetDir = path.join(resolvedUploadRoot, id)
		targetDir = uploadTargetDir
		const reservation = await reserveUploadQuota(
			resolvedUploadRoot,
			uploadTargetDir,
			aggregateLimit,
		)
		quotaReservation = reservation
		await fs.promises.mkdir(uploadTargetDir, { mode: 0o700 })
		ownsTargetDir = true
		await registerUploadDirectory(reservation)
		const uploadTemporaryPath = path.join(
			uploadTargetDir,
			`.${randomUUID()}.upload`,
		)
		temporaryPath = uploadTemporaryPath
		fileHandle = await fs.promises.open(uploadTemporaryPath, "wx", 0o600)
		const uploadHandle = fileHandle
		const {
			name,
			mimeType: uploadedMimeType,
			size,
		} = await parseMultipartToFile(
			req,
			boundary,
			async (chunk) => {
				reserveUploadBytes(reservation, chunk.length, aggregateLimit)
				let offset = 0
				while (offset < chunk.length) {
					const result = await uploadHandle.write(
						chunk,
						offset,
						chunk.length - offset,
						null,
					)
					if (result.bytesWritten <= 0) {
						throw new Error("Upload file write made no progress")
					}
					offset += result.bytesWritten
				}
			},
			maxFileBytes,
		)
		// Normalize Windows slashes and extract the safe basename after parsing.
		const normalizedName = name.replace(/\\/g, "/")
		const safeName = path.basename(normalizedName)
		if (!safeName || safeName === "." || safeName === "..") {
			json(res, 400, { ok: false, error: "Invalid file name" })
			return
		}

		const mimeType = getSafeMimeType(uploadedMimeType, safeName)
		const filePath = path.join(uploadTargetDir, safeName)
		completedPath = filePath
		await fileHandle.close()
		fileHandle = null
		const uploadedStat = await withUploadQuotaLock(
			resolvedUploadRoot,
			async () => {
				let currentRoot: string
				try {
					currentRoot = await fs.promises.realpath(getUploadDir())
				} catch {
					throw new UploadRootChangedError()
				}
				if (currentRoot !== resolvedUploadRoot)
					throw new UploadRootChangedError()
				// The destination directory is unique to this upload and created exclusively.
				await fs.promises.rename(uploadTemporaryPath, filePath)
				temporaryPath = null
				const stat = await fs.promises.stat(filePath)
				if (!stat.isFile() || stat.size !== reservation.bytes) {
					throw new Error("Uploaded file size changed before publication")
				}
				const quotaState = getUploadQuotaState(resolvedUploadRoot)
				quotaState.reservedBytes = Math.max(
					0,
					quotaState.reservedBytes - reservation.bytes,
				)
				quotaState.persistedBytes += stat.size
				quotaState.activeDirectories.delete(uploadTargetDir)
				reservation.released = true
				return stat
			},
		)
		const file: SharedFile = {
			id,
			name: safeName,
			mimeType,
			size,
			uploadedAt: Date.now(),
			uploadedBy,
			diskPath: filePath,
			device: uploadedStat.dev,
			inode: uploadedStat.ino,
		}
		await withServerConfigLock(() => {
			let currentRoot: string
			try {
				currentRoot = fs.realpathSync(getUploadDir())
			} catch {
				throw new UploadRootChangedError()
			}
			if (currentRoot !== resolvedUploadRoot) throw new UploadRootChangedError()
			fileStore.set(id, file)
			published = true
		})
		logger.info(`File uploaded to ${filePath} (${size} bytes) by ${uploadedBy}`)

		// Notify all SSE subscribers
		broadcastFileEvent({
			type: "incoming-file",
			fileId: id,
			name: safeName,
			size,
			mimeType,
			uploadedAt: file.uploadedAt,
			uploadedBy,
		})

		json(res, 200, { ok: true, fileId: id, path: filePath })
	} catch (err) {
		logger.error(`File upload error: ${String(err)}`)
		if (res.destroyed || res.writableEnded) return
		// The unread request body is abandoned; close the connection after the response.
		res.setHeader("Connection", "close")
		res.shouldKeepAlive = false
		if (err instanceof PayloadTooLargeError) {
			json(res, 413, { ok: false, error: err.message })
		} else if (err instanceof AggregateQuotaExceededError) {
			json(res, 507, { ok: false, error: err.message })
		} else if (err instanceof UploadQuotaUnavailableError) {
			json(res, 503, { ok: false, error: err.message })
		} else if (err instanceof UploadRootChangedError) {
			json(res, 409, { ok: false, error: err.message })
		} else if (err instanceof InvalidMultipartError) {
			json(res, 400, { ok: false, error: "Invalid multipart upload" })
		} else {
			json(res, 400, { ok: false, error: "Failed to upload file" })
		}
	} finally {
		try {
			if (fileHandle) await fileHandle.close().catch(() => {})
			if (!published) {
				if (temporaryPath) {
					await fs.promises.rm(temporaryPath, { force: true }).catch(() => {})
				}
				if (completedPath) {
					await fs.promises.unlink(completedPath).catch(() => {})
				}
				if (targetDir && ownsTargetDir) {
					await fs.promises
						.rm(targetDir, { recursive: true, force: true })
						.catch(() => {})
				}
			}
		} finally {
			if (quotaReservation) await releaseUploadQuota(quotaReservation)
			releaseUploadSlot()
		}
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
	expectedIdentity?: Pick<SharedFile, "device" | "inode">,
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
			(expectedIdentity !== undefined &&
				(openedStat.dev !== expectedIdentity.device ||
					openedStat.ino !== expectedIdentity.inode)) ||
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
	await streamValidatedFile(
		resolution.path,
		file.name,
		file.mimeType,
		res,
		file,
	)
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
		const accountingRoot = activeRoots.find((root) =>
			isWithinDirectory(root.realPath, resolution.path),
		)?.realPath
		const removeUploadedFile = async () => {
			try {
				const stat = await fs.promises.lstat(file.diskPath)
				if (
					stat.isFile() &&
					stat.dev === file.device &&
					stat.ino === file.inode
				) {
					await fs.promises.unlink(file.diskPath)
					if (accountingRoot) {
						const quotaState = uploadQuotaStates.get(accountingRoot)
						if (quotaState) {
							quotaState.persistedBytes = Math.max(
								0,
								quotaState.persistedBytes - stat.size,
							)
						}
					}
					await fs.promises.rmdir(path.dirname(file.diskPath)).catch(() => {})
				}
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
			}
		}
		try {
			await withServerConfigLock(async () => {
				if (!accountingRoot) return
				const currentRoots = await getAllowedPathRoots()
				if (
					!currentRoots.some(
						(root) =>
							root.realPath === accountingRoot &&
							isWithinDirectory(root.realPath, file.diskPath),
					)
				) {
					return
				}
				await withUploadQuotaLock(accountingRoot, removeUploadedFile)
			})
		} catch {
			json(res, 500, { error: "Failed to delete shared file" })
			return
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
		drainWaiter: null,
	}
	notifyClients.set(res, client)
	const cleanup = () => {
		removeFileEventClient(res, client)
	}
	res.on("close", cleanup)
	res.on("error", cleanup)
	client.keepAlive = setInterval(() => {
		if (client.pendingSnapshot || client.drainWaiter) return
		try {
			if (!res.write(": keep-alive\n\n")) {
				client.pendingSnapshot = true
				void flushQueuedFileEvents(res, client, true)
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
		const snapshotWritten = res.write(
			`data: ${JSON.stringify({ type: "snapshot", files })}\n\n`,
		)
		if (!snapshotWritten) {
			await flushQueuedFileEvents(res, client, true)
			return
		}
	} catch {
		// End the stream so the client reconnects instead of waiting on one
		// that never gets the snapshot or later events.
		res.end()
		cleanup()
		return
	}
	await flushQueuedFileEvents(res, client, false)
}
