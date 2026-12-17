"use client"

import type React from "react"
import {
	createContext,
	useContext,
	useState,
	useCallback,
	useEffect,
	useMemo,
	useRef,
} from "react"
import { getLocalStorageItem } from "../utils/safeLocalStorage"
import {
	applySharedFileEvent,
	type SharedFileEvent,
	type SharedFileInfo,
} from "../utils/sharedFileEvents"

export type { SharedFileInfo }

export interface DirectoryItem {
	name: string
	path: string
	isDir: boolean
	size: number
	mimeType: string
	modifiedAt: number
}

export type SortBy = "modifiedAt" | "name" | "size" | "type"
export type SortOrder = "asc" | "desc"

interface FileShareContextType {
	/** Files known to this client (host or remote) */
	sharedFiles: SharedFileInfo[]
	/** Upload a file; returns the fileId or throws */
	uploadFile: (file: File) => Promise<string>
	/** Delete a file from the shared store */
	deleteFile: (fileId: string) => Promise<void>
	/** Whether the send-file overlay is open */
	overlayOpen: boolean
	setOverlayOpen: (open: boolean) => void
	/** Upload progress per fileId (0–100) */
	uploadProgress: Record<string, number>
	/** Remote directory explorer state & handlers */
	currentPath: string
	parentPath: string | null
	directoryItems: DirectoryItem[]
	selectedItem: DirectoryItem | null
	setSelectedItem: (item: DirectoryItem | null) => void
	isLoadingDir: boolean
	sortBy: SortBy
	sortOrder: SortOrder
	setSortBy: (sortBy: SortBy) => void
	setSortOrder: (sortOrder: SortOrder) => void
	fetchDirectory: (
		dirPath?: string,
		options?: { sortBy?: SortBy; sortOrder?: SortOrder },
	) => Promise<void>
	downloadFileByPath: (filePath: string, name: string) => void
}

const FileShareContext = createContext<FileShareContextType | null>(null)

export const useFileShare = () => {
	const ctx = useContext(FileShareContext)
	if (!ctx) throw new Error("useFileShare must be inside FileShareProvider")
	return ctx
}

function getToken(): string | null {
	if (typeof window === "undefined") return null
	return (
		new URLSearchParams(window.location.search).get("token") ||
		getLocalStorageItem("rein_auth_token")
	)
}

function appendTokenQuery(url: string, token: string | null): string {
	if (!token) return url
	const separator = url.includes("?") ? "&" : "?"
	return `${url}${separator}token=${encodeURIComponent(token)}`
}

const SSE_OPEN = 1

export function FileShareProvider({ children }: { children: React.ReactNode }) {
	const [sharedFiles, setSharedFiles] = useState<SharedFileInfo[]>([])
	const [overlayOpen, setOverlayOpen] = useState(false)
	const [uploadProgress, setUploadProgress] = useState<Record<string, number>>(
		{},
	)
	const [currentPath, setCurrentPath] = useState<string>("")
	const [parentPath, setParentPath] = useState<string | null>(null)
	const [directoryItems, setDirectoryItems] = useState<DirectoryItem[]>([])
	const [selectedItem, setSelectedItem] = useState<DirectoryItem | null>(null)
	const [isLoadingDir, setIsLoadingDir] = useState<boolean>(false)
	const [sortBy, setSortByState] = useState<SortBy>("modifiedAt")
	const [sortOrder, setSortOrderState] = useState<SortOrder>("desc")

	const esRef = useRef<EventSource | null>(null)
	const reqSeqRef = useRef(0)
	const browseAbortRef = useRef<AbortController | null>(null)
	const uploadSeqRef = useRef(0)
	const activeXhrsRef = useRef<Set<XMLHttpRequest>>(new Set())
	const isMountedRef = useRef(true)
	const currentPathRef = useRef("")
	const pendingPathRef = useRef<string | null>(null)
	const sortByRef = useRef<SortBy>(sortBy)
	const sortOrderRef = useRef<SortOrder>(sortOrder)
	const appliedSortByRef = useRef<SortBy>(sortBy)
	const appliedSortOrderRef = useRef<SortOrder>(sortOrder)
	const overlayOpenRef = useRef(overlayOpen)
	overlayOpenRef.current = overlayOpen

	const getActiveTargetPath = useCallback(
		() => (pendingPathRef.current ?? currentPathRef.current) || undefined,
		[],
	)

	const restoreAppliedSort = useCallback(() => {
		sortByRef.current = appliedSortByRef.current
		sortOrderRef.current = appliedSortOrderRef.current
		setSortByState(appliedSortByRef.current)
		setSortOrderState(appliedSortOrderRef.current)
	}, [])

	const clearUploadProgress = useCallback((tempId: string) => {
		if (!isMountedRef.current) return
		setUploadProgress((p) => {
			if (!(tempId in p)) return p
			const next = { ...p }
			delete next[tempId]
			return next
		})
	}, [])

	const fetchDirectory = useCallback(
		async (
			dirPath?: string,
			options?: { sortBy?: SortBy; sortOrder?: SortOrder },
		) => {
			browseAbortRef.current?.abort()
			const controller = new AbortController()
			browseAbortRef.current = controller

			const seq = ++reqSeqRef.current
			pendingPathRef.current = dirPath ?? ""
			setIsLoadingDir(true)
			setSelectedItem(null)
			try {
				const token = getToken()
				const effectiveSortBy = options?.sortBy ?? sortByRef.current
				const effectiveSortOrder = options?.sortOrder ?? sortOrderRef.current
				const params = new URLSearchParams()
				if (dirPath) params.set("path", dirPath)
				params.set("sortBy", effectiveSortBy)
				params.set("sortOrder", effectiveSortOrder)
				const baseUrl = `/api/files/browse?${params.toString()}`
				const res = await fetch(appendTokenQuery(baseUrl, token), {
					headers: token ? { Authorization: `Bearer ${token}` } : {},
					signal: controller.signal,
				})
				if (!res.ok) {
					throw new Error(`Directory browse failed with status ${res.status}`)
				}
				const data = (await res.json()) as {
					currentPath: string
					parentPath: string | null
					items: DirectoryItem[]
				}
				if (seq === reqSeqRef.current && data.currentPath) {
					setCurrentPath(data.currentPath)
					currentPathRef.current = data.currentPath
					setParentPath(data.parentPath)
					setDirectoryItems(data.items ?? [])
					appliedSortByRef.current = effectiveSortBy
					appliedSortOrderRef.current = effectiveSortOrder
				} else if (seq === reqSeqRef.current) {
					restoreAppliedSort()
				}
			} catch (e) {
				if (
					controller.signal.aborted ||
					(e instanceof Error && e.name === "AbortError")
				) {
					return
				}
				console.error("Failed to browse directory:", e)
				if (seq === reqSeqRef.current) {
					restoreAppliedSort()
				}
			} finally {
				if (seq === reqSeqRef.current && isMountedRef.current) {
					pendingPathRef.current = null
					setIsLoadingDir(false)
				}
			}
		},
		[restoreAppliedSort],
	)

	const updateSort = useCallback(
		(nextSortBy: SortBy, nextSortOrder: SortOrder) => {
			sortByRef.current = nextSortBy
			sortOrderRef.current = nextSortOrder
			setSortByState(nextSortBy)
			setSortOrderState(nextSortOrder)
			void fetchDirectory(getActiveTargetPath(), {
				sortBy: nextSortBy,
				sortOrder: nextSortOrder,
			})
		},
		[fetchDirectory, getActiveTargetPath],
	)

	const setSortBy = useCallback(
		(nextSortBy: SortBy) => updateSort(nextSortBy, sortOrderRef.current),
		[updateSort],
	)

	const setSortOrder = useCallback(
		(nextSortOrder: SortOrder) => updateSort(sortByRef.current, nextSortOrder),
		[updateSort],
	)

	useEffect(() => {
		if (overlayOpen) {
			fetchDirectory(currentPathRef.current || undefined)
		}
	}, [overlayOpen, fetchDirectory])

	useEffect(() => {
		const token = getToken()
		const sseUrl = appendTokenQuery("/api/files/events", token)
		const es = new EventSource(sseUrl)
		esRef.current = es

		es.onmessage = (ev) => {
			try {
				const msg = JSON.parse(ev.data) as SharedFileEvent

				if (msg.type === "incoming-file" || msg.type === "snapshot") {
					setSharedFiles((prev) => applySharedFileEvent(prev, msg))
					// Refresh directory when overlay is open
					if (overlayOpenRef.current) {
						fetchDirectory(getActiveTargetPath())
					}
				} else if (msg.type === "file-deleted") {
					setSharedFiles((prev) => applySharedFileEvent(prev, msg))
					setSelectedItem(null)
					if (overlayOpenRef.current) {
						fetchDirectory(getActiveTargetPath())
					}
				}
			} catch {}
		}

		es.onerror = () => {}

		return () => {
			es.close()
			if (esRef.current === es) {
				esRef.current = null
			}
		}
	}, [fetchDirectory, getActiveTargetPath])

	useEffect(() => {
		isMountedRef.current = true
		return () => {
			isMountedRef.current = false
			browseAbortRef.current?.abort()
			for (const xhr of activeXhrsRef.current) {
				xhr.abort()
			}
			activeXhrsRef.current.clear()
		}
	}, [])

	const uploadFile = useCallback(
		async (file: File): Promise<string> => {
			const tempId = `upload-${Date.now()}-${++uploadSeqRef.current}`
			setUploadProgress((p) => ({ ...p, [tempId]: 0 }))

			const formData = new FormData()
			formData.append("file", file)

			const token = getToken()

			return new Promise<string>((resolve, reject) => {
				const xhr = new XMLHttpRequest()
				activeXhrsRef.current.add(xhr)
				xhr.open("POST", appendTokenQuery("/api/files/upload", token))
				if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`)

				xhr.upload.onprogress = (e) => {
					if (!isMountedRef.current) return
					if (e.lengthComputable && e.total > 0) {
						const pct = Math.round((e.loaded / e.total) * 100)
						setUploadProgress((p) =>
							p[tempId] === pct ? p : { ...p, [tempId]: pct },
						)
					}
				}

				xhr.onload = () => {
					activeXhrsRef.current.delete(xhr)
					clearUploadProgress(tempId)
					if (xhr.status === 200) {
						try {
							const resp = JSON.parse(xhr.responseText) as { fileId?: string }
							const realId = resp.fileId ?? tempId
							// When SSE is open, the incoming-file event already triggers a
							// directory refresh; only refresh here if SSE is not open.
							if (
								overlayOpenRef.current &&
								esRef.current?.readyState !== SSE_OPEN
							) {
								fetchDirectory(getActiveTargetPath())
							}
							resolve(realId)
						} catch (err) {
							reject(
								new Error(`Failed to parse upload response: ${String(err)}`),
							)
						}
					} else {
						let serverError: string | undefined
						try {
							serverError = (JSON.parse(xhr.responseText) as { error?: string })
								.error
						} catch {}
						reject(
							new Error(
								`Upload failed: ${serverError ?? `status ${xhr.status}`}`,
							),
						)
					}
				}

				xhr.onerror = () => {
					activeXhrsRef.current.delete(xhr)
					clearUploadProgress(tempId)
					reject(new Error("Network error during upload"))
				}

				xhr.onabort = () => {
					activeXhrsRef.current.delete(xhr)
					clearUploadProgress(tempId)
					reject(new Error("Upload aborted"))
				}

				xhr.send(formData)
			})
		},
		[clearUploadProgress, fetchDirectory, getActiveTargetPath],
	)

	const downloadFileByPath = useCallback((filePath: string, name: string) => {
		const token = getToken()
		const url = appendTokenQuery(
			`/api/files/download?path=${encodeURIComponent(filePath)}`,
			token,
		)
		const a = document.createElement("a")
		a.href = url
		a.download = name
		document.body.appendChild(a)
		a.click()
		document.body.removeChild(a)
	}, [])

	const deleteFile = useCallback(async (fileId: string) => {
		const token = getToken()
		const res = await fetch(
			appendTokenQuery(
				`/api/files?fileId=${encodeURIComponent(fileId)}`,
				token,
			),
			{
				method: "DELETE",
				headers: token ? { Authorization: `Bearer ${token}` } : {},
			},
		)
		if (!res.ok) {
			let serverError: string | undefined
			try {
				serverError = ((await res.json()) as { error?: string }).error
			} catch {}
			throw new Error(`Delete failed: ${serverError ?? `status ${res.status}`}`)
		}
	}, [])

	const contextValue = useMemo<FileShareContextType>(
		() => ({
			sharedFiles,
			uploadFile,
			deleteFile,
			overlayOpen,
			setOverlayOpen,
			uploadProgress,
			currentPath,
			parentPath,
			directoryItems,
			selectedItem,
			setSelectedItem,
			isLoadingDir,
			sortBy,
			sortOrder,
			setSortBy,
			setSortOrder,
			fetchDirectory,
			downloadFileByPath,
		}),
		[
			sharedFiles,
			uploadFile,
			deleteFile,
			overlayOpen,
			uploadProgress,
			currentPath,
			parentPath,
			directoryItems,
			selectedItem,
			isLoadingDir,
			sortBy,
			sortOrder,
			setSortBy,
			setSortOrder,
			fetchDirectory,
			downloadFileByPath,
		],
	)

	return (
		<FileShareContext.Provider value={contextValue}>
			{children}
		</FileShareContext.Provider>
	)
}
