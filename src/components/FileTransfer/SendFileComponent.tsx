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
	Check,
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

function ItemIcon({
	item,
	size = 18,
	boxClass = "w-9 h-9 rounded-xl",
}: {
	item: DirectoryItem
	size?: number
	boxClass?: string
}) {
	const mime = item.mimeType
	let colorClass = "bg-(--os-btn) text-(--os-text)"
	let icon = <File size={size} />

	if (item.isDir) {
		colorClass = "bg-(--os-lavender) text-(--os-lavender-fg)"
		icon = <Folder size={size} />
	} else if (mime.startsWith("image/")) {
		colorClass = "bg-(--os-pink) text-(--os-pink-fg)"
		icon = <FileImage size={size} />
	} else if (mime.startsWith("video/")) {
		colorClass = "bg-(--os-orange) text-(--os-orange-fg)"
		icon = <FileVideo size={size} />
	} else if (mime.startsWith("audio/")) {
		colorClass = "bg-(--os-orange) text-(--os-orange-fg)"
		icon = <FileAudio size={size} />
	} else if (mime.startsWith("text/")) {
		icon = <FileText size={size} />
	} else if (mime.includes("archive") || mime.includes("zip")) {
		icon = <Archive size={size} />
	}

	return (
		<span
			className={`inline-flex items-center justify-center shrink-0 ${boxClass} ${colorClass}`}
		>
			{icon}
		</span>
	)
}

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
			setUploading(true)
			try {
				for (const file of Array.from(files)) {
					await uploadFile(file)
				}
			} catch (err) {
				console.error("Upload error:", err)
			} finally {
				setUploading(false)
			}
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

	const isWindows = /^[a-zA-Z]:/.test(currentPath)
	const pathSegments = currentPath
		? currentPath.split(/[/\\]+/).filter(Boolean)
		: []

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center p-4"
			style={{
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
				className={`relative flex flex-col bg-(--os-surface) w-full max-w-2xl rounded-3xl overflow-hidden shadow-2xl transition-all duration-200 ${
					dragging
						? "border-2 border-dashed border-(--os-pink)"
						: "border border-(--os-divider)"
				}`}
				style={{
					maxHeight: "85dvh",
					height: "600px",
				}}
			>
				{/* Top Header Bar */}
				<div className="flex bg-(--os-panel) items-center justify-between px-5 py-3.5 border-b border-(--os-divider)">
					<div className="flex items-center gap-2">
						<span className="font-bold text-base tracking-tight text-(--os-text)">
							{t("sendFile", "fileExplorer")}
						</span>
					</div>

					<div className="flex items-center gap-2">
						<button
							type="button"
							className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-(--os-pink) text-(--os-pink-fg) font-semibold text-xs hover:brightness-105 active:scale-95 transition-all duration-150 cursor-pointer disabled:bg-(--os-switch-off) disabled:text-(--os-muted)"
							disabled={uploading}
							onClick={() => fileInputRef.current?.click()}
							title={t("sendFile", "uploadTitle")}
						>
							{uploading ? (
								<Loader2 size={15} className="motion-safe:animate-spin" />
							) : (
								<Upload size={15} />
							)}
							<span>{t("sendFile", "upload")}</span>
						</button>
						{parentPath && (
							<button
								type="button"
								className="inline-flex items-center justify-center size-9 rounded-xl bg-(--os-surface-2) text-(--os-text) hover:bg-(--os-btn) active:scale-95 transition-all duration-150 shrink-0 cursor-pointer"
								onClick={() => fetchDirectory(parentPath)}
								title={t("sendFile", "upOneFolder")}
							>
								<Undo2 size={15} />
							</button>
						)}
						<button
							type="button"
							className="inline-flex items-center justify-center size-9 rounded-xl bg-(--os-surface-2) text-(--os-text) hover:bg-(--os-btn) active:scale-95 transition-all duration-150 cursor-pointer"
							onClick={() => fetchDirectory(currentPath)}
							title={t("sendFile", "refreshDirectory")}
						>
							<RefreshCw
								size={15}
								className={isLoadingDir ? "motion-safe:animate-spin" : ""}
							/>
						</button>

						<button
							type="button"
							id="file-share-overlay-close"
							className="inline-flex items-center justify-center size-9 rounded-xl bg-(--os-surface-2) text-(--os-text) hover:bg-(--os-btn) active:scale-95 transition-all duration-150 cursor-pointer"
							onClick={() => setOverlayOpen(false)}
							title={t("sendFile", "close")}
						>
							<X size={16} />
						</button>
					</div>
				</div>

				<div className="flex items-center gap-1.5 px-5 py-2.5 bg-(--os-surface) border-b border-(--os-divider) text-xs overflow-x-auto select-none">
					<button
						type="button"
						className="text-(--os-muted) hover:text-(--os-text) flex items-center gap-1.5 shrink-0 font-medium transition-colors cursor-pointer"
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
							<div key={subPath} className="flex items-center gap-1.5 shrink-0">
								<ChevronRight size={13} className="text-(--os-muted)" />
								<button
									type="button"
									className={`transition-colors cursor-pointer ${
										isLast
											? "px-3 py-1 rounded-lg bg-(--os-lavender) text-(--os-lavender-fg) font-semibold"
											: "px-1.5 py-1 rounded-lg text-(--os-muted) hover:text-(--os-text) hover:bg-(--os-surface-2) font-medium"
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
				<div className="flex items-center gap-2 px-5 py-2.5 bg-(--os-surface) border-b border-(--os-divider)">
					<div className="relative flex-1">
						<Search
							size={15}
							className="absolute left-3 top-1/2 -translate-y-1/2 text-(--os-muted) pointer-events-none"
						/>
						<input
							type="text"
							value={searchQuery}
							onChange={(e) => setSearchQuery(e.target.value)}
							placeholder={t("sendFile", "searchPlaceholder")}
							aria-label={t("sendFile", "searchPlaceholder")}
							className="h-9 w-full rounded-xl pl-9 pr-8 bg-(--os-recessed) text-(--os-text) placeholder:text-(--os-muted) text-xs focus:outline-none focus:ring-2 focus:ring-(--os-pink)"
						/>
						{searchQuery && (
							<button
								type="button"
								className="inline-flex items-center justify-center size-6 rounded-full bg-(--os-surface-2) text-(--os-muted) hover:text-(--os-text) absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
								onClick={() => setSearchQuery("")}
								title={t("sendFile", "clearSearch")}
								aria-label={t("sendFile", "clearSearch")}
							>
								<X size={12} />
							</button>
						)}
					</div>

					<div ref={filterRef} className="relative shrink-0">
						<button
							ref={filterButtonRef}
							type="button"
							className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold transition-all duration-150 cursor-pointer ${
								filterOpen
									? "bg-(--os-pink) text-(--os-pink-fg)"
									: "bg-(--os-surface-2) text-(--os-text) hover:bg-(--os-btn)"
							}`}
							onClick={() => setFilterOpen((prev) => !prev)}
							aria-expanded={filterOpen}
							aria-haspopup="true"
						>
							<SlidersHorizontal size={14} />
							<span>{t("sendFile", "filterSort")}</span>
						</button>

						{filterOpen && (
							<div className="absolute right-0 mt-1.5 w-52 max-h-[calc(85dvh-10rem)] overflow-y-auto rounded-2xl bg-(--os-panel) border border-(--os-divider) shadow-md p-2.5 z-30 origin-top-right animate-in fade-in zoom-in-95 slide-in-from-top-1 duration-150 motion-reduce:animate-none">
								<fieldset className="min-w-0">
									<legend className="text-[10px] font-semibold uppercase tracking-wider text-(--os-muted) px-2 mb-1">
										{t("sendFile", "sortBy")}
									</legend>
									<div className="flex flex-col gap-0.5">
										{SORT_BY_OPTIONS.map((opt) => {
											const checked = sortBy === opt.value
											return (
												<label
													key={opt.value}
													className={`flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-xl cursor-pointer text-xs transition-colors duration-100 has-focus-visible:outline-2 has-focus-visible:outline-(--os-pink) ${
														checked
															? "bg-(--os-btn) text-(--os-text) font-semibold"
															: "text-(--os-muted) hover:text-(--os-text) hover:bg-(--os-surface-2)"
													}`}
												>
													<input
														type="radio"
														name="file-sort-by"
														className="sr-only"
														checked={checked}
														onChange={() => setSortBy(opt.value)}
													/>
													<span>{t("sendFile", opt.labelKey)}</span>
													<span
														aria-hidden="true"
														className={`flex items-center justify-center size-4 rounded-full shrink-0 transition-colors duration-100 ${
															checked
																? "bg-(--os-pink) text-(--os-pink-fg)"
																: "bg-(--os-recessed) border border-(--os-divider)"
														}`}
													>
														{checked && <Check size={10} strokeWidth={3} />}
													</span>
												</label>
											)
										})}
									</div>
								</fieldset>

								<div className="h-px bg-(--os-divider) my-2" />

								<fieldset className="min-w-0">
									<legend className="text-[10px] font-semibold uppercase tracking-wider text-(--os-muted) px-2 mb-1">
										{t("sendFile", "sortOrder")}
									</legend>
									<div className="flex flex-col gap-0.5">
										{SORT_ORDER_OPTIONS.map((opt) => {
											const checked = sortOrder === opt.value
											return (
												<label
													key={opt.value}
													className={`flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-xl cursor-pointer text-xs transition-colors duration-100 has-focus-visible:outline-2 has-focus-visible:outline-(--os-pink) ${
														checked
															? "bg-(--os-btn) text-(--os-text) font-semibold"
															: "text-(--os-muted) hover:text-(--os-text) hover:bg-(--os-surface-2)"
													}`}
												>
													<input
														type="radio"
														name="file-sort-order"
														className="sr-only"
														checked={checked}
														onChange={() => setSortOrder(opt.value)}
													/>
													<span>{t("sendFile", opt.labelKey)}</span>
													<span
														aria-hidden="true"
														className={`flex items-center justify-center size-4 rounded-full shrink-0 transition-colors duration-100 ${
															checked
																? "bg-(--os-pink) text-(--os-pink-fg)"
																: "bg-(--os-recessed) border border-(--os-divider)"
														}`}
													>
														{checked && <Check size={10} strokeWidth={3} />}
													</span>
												</label>
											)
										})}
									</div>
								</fieldset>
							</div>
						)}
					</div>
				</div>

				{/* Directory Content List */}
				<div className="flex-1 bg-(--os-surface) overflow-y-auto rein-explorer-scroll my-1 mr-1 px-4 py-2.5">
					{isLoadingDir ? (
						<div className="flex flex-col items-center justify-center h-full gap-2 text-(--os-muted)">
							<Loader2
								size={24}
								className="motion-safe:animate-spin text-(--os-pink)"
							/>
							<span className="text-xs font-medium">
								{t("sendFile", "loadingFolder")}
							</span>
						</div>
					) : directoryItems.length === 0 ? (
						<div className="flex flex-col items-center justify-center h-full text-(--os-muted) gap-2">
							<Folder size={36} />
							<p className="text-xs">{t("sendFile", "directoryEmpty")}</p>
						</div>
					) : filteredItems.length === 0 ? (
						<div className="flex flex-col items-center justify-center h-full text-(--os-muted) gap-2">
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
											className="flex items-center gap-1.5 w-full text-left px-1 py-0.5 text-xs font-semibold text-(--os-muted) hover:text-(--os-text) transition-colors select-none cursor-pointer"
										>
											{isOpen ? (
												<ChevronDown size={14} />
											) : (
												<ChevronRight size={14} />
											)}
											<span>{t("sendFile", GROUP_LABEL_KEYS[group.key])}</span>
											<span className="px-2 py-0.5 rounded-full bg-(--os-surface-2) text-(--os-muted) text-[10px] font-mono ml-1">
												{group.items.length}
											</span>
										</button>

										{isOpen && (
											<div className="rounded-2xl bg-(--os-panel) overflow-hidden divide-y divide-(--os-divider)">
												{group.items.map((item) => {
													const isSelected = selectedItem?.path === item.path
													return (
														<button
															key={item.path}
															type="button"
															className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-left transition-colors duration-150 select-none cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--os-pink) ${
																isSelected
																	? "bg-(--os-btn)"
																	: "bg-(--os-panel) hover:bg-(--os-surface-2)"
															}`}
															onClick={() => {
																if (item.isDir) {
																	fetchDirectory(item.path)
																} else {
																	setSelectedItem(item)
																}
															}}
														>
															<ItemIcon item={item} size={18} />
															<span className="flex-1 min-w-0 text-sm font-medium text-(--os-text) truncate">
																{item.name}
															</span>
															<span className="text-[11px] text-(--os-muted) shrink-0 hidden sm:inline">
																{formatModifiedDate(item.modifiedAt)}
															</span>
															<span className="text-[11px] text-(--os-muted) font-mono shrink-0 w-16 text-right">
																{item.isDir
																	? t("sendFile", "folder")
																	: formatBytes(item.size)}
															</span>
															<span className="w-5 h-5 shrink-0 flex items-center justify-center">
																{isSelected && (
																	<span className="w-5 h-5 rounded-full bg-(--os-pink) text-(--os-pink-fg) flex items-center justify-center">
																		<Check size={12} strokeWidth={3} />
																	</span>
																)}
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
					<div className="flex items-center justify-between px-5 py-3 bg-(--os-panel) border-t border-(--os-divider)">
						<div className="flex items-center gap-3 min-w-0">
							<ItemIcon
								item={selectedItem}
								size={20}
								boxClass="w-10 h-10 rounded-xl"
							/>
							<div className="min-w-0">
								<p className="text-sm font-semibold text-(--os-text) truncate">
									{selectedItem.name}
								</p>
								<p className="text-xs text-(--os-muted) font-mono">
									{formatBytes(selectedItem.size)}
								</p>
							</div>
						</div>

						<div className="flex items-center gap-2 shrink-0">
							<button
								type="button"
								className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-(--os-pink) text-(--os-pink-fg) font-semibold text-xs hover:brightness-105 active:scale-95 transition-all duration-150 cursor-pointer"
								onClick={() =>
									downloadFileByPath(selectedItem.path, selectedItem.name)
								}
							>
								<Download size={15} />
								<span>{t("sendFile", "download")}</span>
							</button>

							<button
								type="button"
								className="inline-flex items-center justify-center size-9 rounded-xl bg-(--os-surface-2) text-(--os-muted) hover:text-(--os-text) hover:bg-(--os-btn) active:scale-95 transition-all duration-150 cursor-pointer"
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
