"use client"
import type React from "react"
import { useRef, useState, useCallback, useEffect, useMemo } from "react"
import {
	useFileShare,
	type DirectoryItem,
	type SortBy,
	type SortOrder,
} from "../../contexts/FileShareContext"
import {
	groupItemsByAge,
	type AgeGroupKey,
} from "../../utils/fileShareGrouping"
import { t } from "../../utils/i18n"
import {
	Upload,
	X,
	Folder,
	File,
	FileText,
	FileImage,
	FileVideo,
	FileAudio,
	Archive,
	Download,
	Loader2,
	RefreshCw,
	ChevronRight,
	ChevronDown,
	Home,
	Undo2,
	Search,
	SlidersHorizontal,
} from "lucide-react"

function formatModifiedDate(modifiedAt: number): string {
	return new Date(modifiedAt).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
		year: "numeric",
	})
}

const SORT_BY_OPTIONS: {
	value: SortBy
	labelKey: "sortModifiedAt" | "sortName" | "sortSize" | "sortType"
}[] = [
	{ value: "modifiedAt", labelKey: "sortModifiedAt" },
	{ value: "name", labelKey: "sortName" },
	{ value: "size", labelKey: "sortSize" },
	{ value: "type", labelKey: "sortType" },
]

const SORT_ORDER_OPTIONS: {
	value: SortOrder
	labelKey: "orderDesc" | "orderAsc"
}[] = [
	{ value: "desc", labelKey: "orderDesc" },
	{ value: "asc", labelKey: "orderAsc" },
]

const GROUP_LABEL_KEYS: Record<
	AgeGroupKey,
	"groupRecent" | "groupWeekAgo" | "groupMonthPlus"
> = {
	recent: "groupRecent",
	weekAgo: "groupWeekAgo",
	monthPlus: "groupMonthPlus",
}

function formatBytes(bytes: number): string {
	if (bytes === 0) return "0 B"
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
	if (bytes < 1024 * 1024 * 1024)
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function ItemIcon({ item, size = 20 }: { item: DirectoryItem; size?: number }) {
	if (item.isDir)
		return <Folder size={size} className="text-primary shrink-0" />
	const mime = item.mimeType
	if (mime.startsWith("image/"))
		return <FileImage size={size} className="text-accent shrink-0" />
	if (mime.startsWith("video/"))
		return <FileVideo size={size} className="text-secondary shrink-0" />
	if (mime.startsWith("audio/"))
		return <FileAudio size={size} className="text-warning shrink-0" />
	if (mime.startsWith("text/"))
		return <FileText size={size} className="text-info shrink-0" />
	if (mime.includes("archive") || mime.includes("zip"))
		return <Archive size={size} className="text-error shrink-0" />
	return <File size={size} className="opacity-60 shrink-0" />
}

type UploadResult = { id: number; name: string; error: string | null }

export function FileShareOverlay() {
	const {
		overlayOpen,
		setOverlayOpen,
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
		uploadFile,
	} = useFileShare()

	const [uploading, setUploading] = useState(false)
	const [results, setResults] = useState<UploadResult[]>([])
	const queueRef = useRef<File[] | null>(null)
	useEffect(
		() => () => {
			queueRef.current = null
		},
		[],
	)
	const [dragging, setDragging] = useState(false)
	const [searchQuery, setSearchQuery] = useState("")
	const [prevPath, setPrevPath] = useState(currentPath)
	const [filterOpen, setFilterOpen] = useState(false)

	if (prevPath !== currentPath) {
		setPrevPath(currentPath)
		setSearchQuery("")
	}
	const [openGroups, setOpenGroups] = useState<Record<AgeGroupKey, boolean>>({
		recent: true,
		weekAgo: true,
		monthPlus: true,
	})
	const fileInputRef = useRef<HTMLInputElement>(null)
	const dropZoneRef = useRef<HTMLDivElement>(null)
	const filterRef = useRef<HTMLDivElement>(null)
	const filterButtonRef = useRef<HTMLButtonElement>(null)

	useEffect(() => {
		if (!overlayOpen) {
			setSelectedItem(null)
			setSearchQuery("")
			setFilterOpen(false)
		}
	}, [overlayOpen, setSelectedItem])

	useEffect(() => {
		if (!filterOpen) return
		const handlePointerDown = (e: PointerEvent) => {
			if (!filterRef.current?.contains(e.target as Node)) {
				setFilterOpen(false)
			}
		}
		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				filterButtonRef.current?.focus()
				setFilterOpen(false)
			}
		}
		document.addEventListener("pointerdown", handlePointerDown)
		document.addEventListener("keydown", handleKeyDown)
		return () => {
			document.removeEventListener("pointerdown", handlePointerDown)
			document.removeEventListener("keydown", handleKeyDown)
		}
	}, [filterOpen])

	const filteredItems = useMemo(() => {
		const q = searchQuery.trim().toLowerCase()
		if (!q) return directoryItems
		return directoryItems.filter((item) => item.name.toLowerCase().includes(q))
	}, [directoryItems, searchQuery])

	const groupedItems = useMemo(
		() => groupItemsByAge(filteredItems),
		[filteredItems],
	)

	const toggleGroup = useCallback((key: AgeGroupKey) => {
		setOpenGroups((prev) => ({ ...prev, [key]: !prev[key] }))
	}, [])

	const handleDragOver = useCallback((e: React.DragEvent) => {
		e.preventDefault()
		setDragging(true)
	}, [])

	const handleDragLeave = useCallback((e: React.DragEvent) => {
		if (!dropZoneRef.current?.contains(e.relatedTarget as Node)) {
			setDragging(false)
		}
	}, [])

	const processFilesUpload = useCallback(
		async (files: FileList | File[]) => {
			// A second drop while uploading joins the same sequential batch.
			if (queueRef.current) {
				queueRef.current.push(...Array.from(files))
				return
			}
			const queue = Array.from(files)
			queueRef.current = queue
			setResults([])
			setUploading(true)
			const completed: UploadResult[] = []
			for (const file of queue) {
				let error: string | null = null
				try {
					await uploadFile(file)
				} catch (err) {
					error =
						err instanceof Error && err.message.trim()
							? err.message
							: t("sendFile", "uploadFailed")
				}
				if (queueRef.current !== queue) return
				completed.push({ id: completed.length, name: file.name, error })
			}
			queueRef.current = null
			setResults(completed)
			setUploading(false)
		},
		[uploadFile],
	)

	const handleDrop = useCallback(
		(e: React.DragEvent) => {
			e.preventDefault()
			setDragging(false)
			if (e.dataTransfer.files.length) {
				processFilesUpload(e.dataTransfer.files)
			}
		},
		[processFilesUpload],
	)

	const handleFileInput = useCallback(
		(e: React.ChangeEvent<HTMLInputElement>) => {
			if (e.target.files?.length) {
				processFilesUpload(e.target.files)
				e.target.value = ""
			}
		},
		[processFilesUpload],
	)

	if (!overlayOpen) return null

	const failed = results.filter((result) => result.error !== null).length
	const isWindows = /^[a-zA-Z]:/.test(currentPath)
	const pathSegments = currentPath
		? currentPath.split(/[/\\]+/).filter(Boolean)
		: []

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center p-4"
			style={{
				backdropFilter: "blur(8px)",
				backgroundColor: "rgba(0,0,0,0.6)",
			}}
		>
			<input
				ref={fileInputRef}
				type="file"
				multiple
				className="hidden"
				onChange={handleFileInput}
				id="file-share-overlay-file-input"
			/>

			<section
				ref={dropZoneRef}
				aria-label={t("sendFile", "dropZoneAriaLabel")}
				onDragOver={handleDragOver}
				onDragLeave={handleDragLeave}
				onDrop={handleDrop}
				className="relative flex flex-col bg-secondary-content w-full max-w-2xl rounded-2xl overflow-hidden shadow-2xl transition-all duration-200"
				style={{
					border: dragging
						? "2px dashed hsl(var(--p))"
						: "1px solid hsl(var(--b3))",
					maxHeight: "85dvh",
					height: "600px",
				}}
			>
				{/* Top Header Bar */}
				<div className="flex bg-base-100 items-center justify-between px-5 py-3 border-b border-base-300">
					<div className="flex items-center gap-2">
						<span className="font-semibold text-base">
							{t("sendFile", "fileExplorer")}
						</span>
					</div>

					<div className="flex items-center gap-2">
						<button
							type="button"
							className="btn btn-sm btn-primary gap-1.5 rounded-lg"
							disabled={uploading}
							onClick={() => fileInputRef.current?.click()}
							title={t("sendFile", "uploadTitle")}
						>
							{uploading ? (
								<Loader2 size={16} className="motion-safe:animate-spin" />
							) : (
								<Upload size={16} />
							)}
							<span>{t("sendFile", "upload")}</span>
						</button>
						{parentPath && (
							<button
								type="button"
								className="btn btn-ghost btn-xs btn-circle shrink-0"
								onClick={() => fetchDirectory(parentPath)}
								title={t("sendFile", "upOneFolder")}
							>
								<Undo2 size={15} />
							</button>
						)}
						<button
							type="button"
							className="btn btn-ghost btn-sm btn-circle"
							onClick={() => fetchDirectory(currentPath)}
							title={t("sendFile", "refreshDirectory")}
						>
							<RefreshCw
								size={16}
								className={isLoadingDir ? "motion-safe:animate-spin" : ""}
							/>
						</button>

						<button
							type="button"
							id="file-share-overlay-close"
							className="btn btn-ghost btn-sm btn-circle"
							onClick={() => setOverlayOpen(false)}
							title={t("sendFile", "close")}
						>
							<X size={18} />
						</button>
					</div>
				</div>

				{results.length > 0 && (
					<div className="bg-base-100 border-b border-base-300 px-5 py-2 flex items-start gap-2 text-xs">
						<div role="status" className="flex-1 min-w-0">
							<p className="font-semibold">
								{t("sendFile", "uploadSummary", {
									uploaded: results.length - failed,
									failed,
								})}
							</p>
							<ul className="max-h-24 overflow-y-auto break-all">
								{results.map((result) => (
									<li
										key={result.id}
										className={result.error ? "text-error" : ""}
									>
										<bdi>{result.name}</bdi> —{" "}
										{result.error ?? t("sendFile", "uploaded")}
									</li>
								))}
							</ul>
						</div>
						<button
							type="button"
							className="btn btn-ghost btn-xs btn-circle"
							aria-label={t("sendFile", "dismissResults")}
							onClick={() => setResults([])}
						>
							<X size={14} />
						</button>
					</div>
				)}

				<div className="flex items-center gap-1.5 px-4 py-2.5 bg-base-200/50 border-b border-base-300 text-xs overflow-x-auto select-none">
					<button
						type="button"
						className="hover:text-primary flex items-center gap-1 shrink-0 opacity-70 font-medium"
						onClick={() => fetchDirectory("")}
					>
						<Home size={14} />
						<span>{t("sendFile", "sharedRoot")}</span>
					</button>

					{pathSegments.map((segment, idx) => {
						let subPath: string
						if (isWindows) {
							const drive = pathSegments[0]
							subPath =
								idx === 0
									? `${drive}\\`
									: pathSegments.slice(0, idx + 1).join("\\")
						} else {
							subPath = `/${pathSegments.slice(0, idx + 1).join("/")}`
						}
						const isLast = idx === pathSegments.length - 1
						return (
							<div key={subPath} className="flex items-center gap-1 shrink-0">
								<ChevronRight size={12} className="opacity-40" />
								<button
									type="button"
									className={`hover:text-primary transition-colors ${
										isLast ? "font-bold text-primary" : "opacity-70 font-medium"
									}`}
									onClick={() => fetchDirectory(subPath)}
								>
									{segment}
								</button>
							</div>
						)
					})}
				</div>

				{/* Toolbar: Search & Sort Filter */}
				<div className="flex items-center gap-2 px-4 py-2 bg-base-200/30 border-b border-base-300">
					<div className="relative flex-1">
						<Search
							size={14}
							className="absolute left-3 top-1/2 -translate-y-1/2 opacity-50 pointer-events-none"
						/>
						<input
							type="text"
							value={searchQuery}
							onChange={(e) => setSearchQuery(e.target.value)}
							placeholder={t("sendFile", "searchPlaceholder")}
							aria-label={t("sendFile", "searchPlaceholder")}
							className="input input-sm input-bordered w-full pl-8 pr-8 bg-base-100"
						/>
						{searchQuery && (
							<button
								type="button"
								className="btn btn-ghost btn-xs btn-circle absolute right-1.5 top-1/2 -translate-y-1/2"
								onClick={() => setSearchQuery("")}
								title={t("sendFile", "clearSearch")}
								aria-label={t("sendFile", "clearSearch")}
							>
								<X size={13} />
							</button>
						)}
					</div>

					<div ref={filterRef} className="relative shrink-0">
						<button
							ref={filterButtonRef}
							type="button"
							className={`btn btn-sm gap-1.5 ${filterOpen ? "btn-primary" : "btn-ghost border border-base-300 bg-base-100"}`}
							onClick={() => setFilterOpen((prev) => !prev)}
							aria-expanded={filterOpen}
							aria-haspopup="true"
						>
							<SlidersHorizontal size={14} />
							<span>{t("sendFile", "filterSort")}</span>
						</button>

						{filterOpen && (
							<div className="absolute right-0 mt-1.5 w-56 max-h-[calc(85dvh-10rem)] overflow-y-auto rounded-xl bg-base-100 border border-base-300 shadow-xl p-3 z-30 space-y-3">
								<fieldset className="min-w-0">
									<legend className="text-[11px] font-semibold uppercase tracking-wider opacity-60 mb-1.5">
										{t("sendFile", "sortBy")}
									</legend>
									<div className="flex flex-col gap-1">
										{SORT_BY_OPTIONS.map((opt) => (
											<label
												key={opt.value}
												className="flex items-center gap-2 px-1.5 py-1 rounded-lg hover:bg-base-200/70 cursor-pointer text-xs"
											>
												<input
													type="radio"
													name="file-sort-by"
													className="radio radio-primary radio-xs"
													checked={sortBy === opt.value}
													onChange={() => setSortBy(opt.value)}
												/>
												<span>{t("sendFile", opt.labelKey)}</span>
											</label>
										))}
									</div>
								</fieldset>

								<div className="border-t border-base-300 pt-2.5">
									<fieldset className="min-w-0">
										<legend className="text-[11px] font-semibold uppercase tracking-wider opacity-60 mb-1.5">
											{t("sendFile", "sortOrder")}
										</legend>
										<div className="flex flex-col gap-1">
											{SORT_ORDER_OPTIONS.map((opt) => (
												<label
													key={opt.value}
													className="flex items-center gap-2 px-1.5 py-1 rounded-lg hover:bg-base-200/70 cursor-pointer text-xs"
												>
													<input
														type="radio"
														name="file-sort-order"
														className="radio radio-primary radio-xs"
														checked={sortOrder === opt.value}
														onChange={() => setSortOrder(opt.value)}
													/>
													<span>{t("sendFile", opt.labelKey)}</span>
												</label>
											))}
										</div>
									</fieldset>
								</div>
							</div>
						)}
					</div>
				</div>

				{/* Directory Content List */}
				<div className="flex-1 bg-base-300/40 overflow-y-auto p-3">
					{isLoadingDir ? (
						<div className="flex flex-col items-center justify-center h-full gap-2 opacity-50">
							<Loader2
								size={24}
								className="motion-safe:animate-spin text-primary"
							/>
							<span className="text-xs font-medium">
								{t("sendFile", "loadingFolder")}
							</span>
						</div>
					) : directoryItems.length === 0 ? (
						<div className="flex flex-col items-center justify-center h-full opacity-40 gap-2">
							<Folder size={36} />
							<p className="text-xs">{t("sendFile", "directoryEmpty")}</p>
						</div>
					) : filteredItems.length === 0 ? (
						<div className="flex flex-col items-center justify-center h-full opacity-40 gap-2">
							<Search size={32} />
							<p className="text-xs">{t("sendFile", "noSearchResults")}</p>
						</div>
					) : (
						<div className="space-y-4">
							{groupedItems.map((group) => {
								const isOpen = openGroups[group.key]
								return (
									<div key={group.key} className="space-y-2">
										<button
											type="button"
											aria-expanded={isOpen}
											onClick={() => toggleGroup(group.key)}
											className="flex items-center gap-1.5 w-full text-left px-1 py-0.5 text-xs font-semibold opacity-75 hover:opacity-100 transition-opacity select-none"
										>
											{isOpen ? (
												<ChevronDown size={14} />
											) : (
												<ChevronRight size={14} />
											)}
											<span>{t("sendFile", GROUP_LABEL_KEYS[group.key])}</span>
											<span className="badge badge-xs badge-ghost ml-1">
												{group.items.length}
											</span>
										</button>

										{isOpen && (
											<div className="flex flex-col gap-1.5">
												{group.items.map((item) => {
													const isSelected = selectedItem?.path === item.path
													return (
														<button
															key={item.path}
															type="button"
															className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl border text-left transition-all select-none ${
																isSelected
																	? "border-primary bg-primary/15 shadow-sm"
																	: "border-base-300 bg-base-100/70 hover:border-primary/50 hover:bg-base-100"
															}`}
															onClick={() => {
																if (item.isDir) {
																	fetchDirectory(item.path)
																} else {
																	setSelectedItem(item)
																}
															}}
														>
															<ItemIcon item={item} size={20} />
															<span className="flex-1 min-w-0 text-sm font-medium truncate">
																{item.name}
															</span>
															<span className="text-[11px] opacity-50 shrink-0 hidden sm:inline">
																{formatModifiedDate(item.modifiedAt)}
															</span>
															<span className="text-[11px] opacity-50 shrink-0 w-16 text-right">
																{item.isDir
																	? t("sendFile", "folder")
																	: formatBytes(item.size)}
															</span>
														</button>
													)
												})}
											</div>
										)}
									</div>
								)
							})}
						</div>
					)}
				</div>

				{/* Bottom Bar */}
				{selectedItem && !selectedItem.isDir && (
					<div className="flex items-center justify-between px-5 py-3 bg-base-100 border-t border-base-300 shadow-lg">
						<div className="flex items-center gap-3 min-w-0">
							<ItemIcon item={selectedItem} size={24} />
							<div className="min-w-0">
								<p className="text-sm font-semibold truncate">
									{selectedItem.name}
								</p>
								<p className="text-xs opacity-50">
									{formatBytes(selectedItem.size)}
								</p>
							</div>
						</div>

						<div className="flex items-center gap-2 shrink-0">
							<button
								type="button"
								className="btn btn-sm btn-primary gap-1.5 rounded-lg shadow-sm"
								onClick={() =>
									downloadFileByPath(selectedItem.path, selectedItem.name)
								}
							>
								<Download size={16} />
								<span>{t("sendFile", "download")}</span>
							</button>

							<button
								type="button"
								className="btn btn-ghost btn-xs btn-circle"
								onClick={() => setSelectedItem(null)}
								title={t("sendFile", "clearSelection")}
							>
								<X size={16} />
							</button>
						</div>
					</div>
				)}
			</section>
		</div>
	)
}
