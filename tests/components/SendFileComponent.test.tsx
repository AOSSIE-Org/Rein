// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FileShareOverlay } from "@/components/FileTransfer/SendFileComponent"
import type {
	DirectoryItem,
	SortBy,
	SortOrder,
} from "@/contexts/FileShareContext"

const mockSetOverlayOpen = vi.fn()
const mockSetSelectedItem = vi.fn()
const mockSetSortBy = vi.fn()
const mockSetSortOrder = vi.fn()
const mockFetchDirectory = vi.fn()
const mockDownloadFileByPath = vi.fn()
const mockUploadFile = vi.fn()

let mockContextValue: {
	overlayOpen: boolean
	setOverlayOpen: (open: boolean) => void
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
	fetchDirectory: (dirPath?: string) => Promise<void>
	downloadFileByPath: (filePath: string, name: string) => void
	uploadFile: (file: File) => Promise<string>
}

vi.mock("@/contexts/FileShareContext", () => ({
	useFileShare: () => mockContextValue,
}))

const NOW = Date.now()
const DAY = 24 * 60 * 60 * 1000

function readFileText(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => resolve(String(reader.result))
		reader.onerror = () =>
			reject(reader.error ?? new Error("Failed to read file"))
		reader.readAsText(file)
	})
}

const sampleItems: DirectoryItem[] = [
	{
		name: "RecentReport.pdf",
		path: "/shared/RecentReport.pdf",
		isDir: false,
		size: 2048,
		mimeType: "application/pdf",
		modifiedAt: NOW - DAY,
	},
	{
		name: "Projects",
		path: "/shared/Projects",
		isDir: true,
		size: 0,
		mimeType: "directory",
		modifiedAt: NOW - 15 * DAY,
	},
	{
		name: "ArchiveNotes.txt",
		path: "/shared/ArchiveNotes.txt",
		isDir: false,
		size: 512,
		mimeType: "text/plain",
		modifiedAt: NOW - 45 * DAY,
	},
]

describe("FileShareOverlay", () => {
	let userAgentSpy: ReturnType<typeof vi.spyOn>

	beforeEach(() => {
		vi.clearAllMocks()
		mockUploadFile.mockReset()
		userAgentSpy = vi
			.spyOn(window.navigator, "userAgent", "get")
			.mockReturnValue(
				"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
			)
		mockContextValue = {
			overlayOpen: true,
			setOverlayOpen: mockSetOverlayOpen,
			currentPath: "/shared",
			parentPath: "/",
			directoryItems: sampleItems,
			selectedItem: null,
			setSelectedItem: mockSetSelectedItem,
			isLoadingDir: false,
			sortBy: "modifiedAt",
			sortOrder: "desc",
			setSortBy: mockSetSortBy,
			setSortOrder: mockSetSortOrder,
			fetchDirectory: mockFetchDirectory,
			downloadFileByPath: mockDownloadFileByPath,
			uploadFile: mockUploadFile,
		}
	})

	afterEach(() => {
		cleanup()
		userAgentSpy.mockRestore()
	})

	it("filters items by search query and resets search when currentPath changes", () => {
		const { rerender } = render(<FileShareOverlay />)
		const searchInput = screen.getByPlaceholderText(
			"Search files...",
		) as HTMLInputElement

		fireEvent.change(searchInput, { target: { value: "report" } })
		expect(screen.getByText("RecentReport.pdf")).toBeTruthy()
		expect(screen.queryByText("Projects")).toBeNull()
		expect(screen.queryByText("ArchiveNotes.txt")).toBeNull()

		mockContextValue = {
			...mockContextValue,
			currentPath: "/shared/Projects",
		}
		rerender(<FileShareOverlay />)
		expect(searchInput.value).toBe("")
	})

	it("opens sort dropdown and triggers setSortBy and setSortOrder", () => {
		render(<FileShareOverlay />)

		fireEvent.click(screen.getByRole("button", { name: "Sort" }))
		const sortByGroup = screen.getByRole("group", { name: "Sort by" })
		const sortOrderGroup = screen.getByRole("group", { name: "Order" })
		const popover = sortByGroup.parentElement
		expect(popover?.className).toContain("overflow-y-auto")
		expect(popover?.className).toContain("max-h-")

		fireEvent.click(within(sortByGroup).getByLabelText("Type"))
		expect(mockSetSortBy).toHaveBeenCalledWith("type")

		fireEvent.click(within(sortOrderGroup).getByLabelText("Ascending"))
		expect(mockSetSortOrder).toHaveBeenCalledWith("asc")
	})

	it("collapses and expands age group sections", () => {
		render(<FileShareOverlay />)

		expect(screen.getByText("RecentReport.pdf")).toBeTruthy()
		const recentHeader = screen.getByRole("button", { name: /^Recent\s*\d+$/i })
		expect(recentHeader.getAttribute("aria-expanded")).toBe("true")

		fireEvent.click(recentHeader)
		expect(recentHeader.getAttribute("aria-expanded")).toBe("false")
		expect(screen.queryByText("RecentReport.pdf")).toBeNull()

		fireEvent.click(recentHeader)
		expect(recentHeader.getAttribute("aria-expanded")).toBe("true")
		expect(screen.getByText("RecentReport.pdf")).toBeTruthy()
	})

	it("restores focus to Sort button on Escape but not on outside pointerdown", () => {
		render(<FileShareOverlay />)

		const sortButton = screen.getByRole("button", { name: "Sort" })
		fireEvent.click(sortButton)

		const nameRadio = screen.getByLabelText("Name")
		nameRadio.focus()
		expect(document.activeElement).toBe(nameRadio)

		fireEvent.keyDown(document, { key: "Escape" })
		expect(screen.queryByLabelText("Name")).toBeNull()
		expect(document.activeElement).toBe(sortButton)

		fireEvent.click(sortButton)
		const searchInput = screen.getByPlaceholderText("Search files...")
		searchInput.focus()
		expect(document.activeElement).toBe(searchInput)

		fireEvent.pointerDown(searchInput)
		expect(screen.queryByLabelText("Name")).toBeNull()
		expect(document.activeElement).toBe(searchInput)
	})

	it("uploads picked files directly on desktop and resets the input after upload settles", async () => {
		let resolveUpload!: (value: string) => void
		mockUploadFile.mockImplementation(
			() =>
				new Promise<string>((resolve) => {
					resolveUpload = resolve
				}),
		)
		render(<FileShareOverlay />)

		const input = document.getElementById(
			"file-share-overlay-file-input",
		) as HTMLInputElement
		const file = new File(["hello"], "hello.txt", { type: "text/plain" })
		Object.defineProperty(input, "files", {
			value: [file],
			configurable: true,
		})
		let valueResetCount = 0
		Object.defineProperty(input, "value", {
			configurable: true,
			get: () => "",
			set: () => {
				valueResetCount += 1
			},
		})

		fireEvent.change(input)

		await waitFor(() => expect(mockUploadFile).toHaveBeenCalledTimes(1))
		expect(mockUploadFile.mock.calls[0][0]).toBe(file)
		expect(valueResetCount).toBe(0)

		await act(async () => {
			resolveUpload("file-id")
		})
		await waitFor(() => expect(valueResetCount).toBe(1))
	})

	it("snapshots picked files before uploading on Android Chromium", async () => {
		userAgentSpy.mockReturnValue(
			"Mozilla/5.0 (Linux; Android 15; 23090RA98G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36",
		)
		mockUploadFile.mockResolvedValue("file-id")
		render(<FileShareOverlay />)

		const input = document.getElementById(
			"file-share-overlay-file-input",
		) as HTMLInputElement
		const file = new File(["android screenshot bytes"], "screenshot.jpg", {
			type: "image/jpeg",
			lastModified: 1_700_000_000_000,
		})
		Object.defineProperty(input, "files", {
			value: [file],
			configurable: true,
		})
		Object.defineProperty(input, "value", {
			configurable: true,
			get: () => "",
			set: () => {},
		})

		fireEvent.change(input)

		await waitFor(() => expect(mockUploadFile).toHaveBeenCalledTimes(1))
		const uploadedFile = mockUploadFile.mock.calls[0][0] as File
		expect(uploadedFile).not.toBe(file)
		expect(uploadedFile.name).toBe("screenshot.jpg")
		expect(uploadedFile.type).toBe("image/jpeg")
		expect(uploadedFile.lastModified).toBe(1_700_000_000_000)
		expect(await readFileText(uploadedFile)).toBe("android screenshot bytes")
	})
})
