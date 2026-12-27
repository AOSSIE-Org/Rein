// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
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
	beforeEach(() => {
		vi.clearAllMocks()
		mockUploadFile.mockReset()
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
	})

	it("continues after a failed pick and reports each result, including duplicate names", async () => {
		const { container } = render(<FileShareOverlay />)
		const input = container.querySelector("input[type=file]")
		if (!input) throw new Error("Missing file picker")
		const files = ["one.txt", "two.txt", "one.txt"].map(
			(name) => new File(["demo"], name),
		)
		mockUploadFile
			.mockResolvedValueOnce("a")
			.mockRejectedValueOnce(new Error("Disk full"))
			.mockResolvedValueOnce("b")
		fireEvent.change(input, { target: { files } })
		const summary = await screen.findByRole("status")
		expect(mockUploadFile.mock.calls.map(([file]) => file)).toEqual(files)
		expect(summary.textContent).toContain("2 uploaded, 1 failed")
		expect(within(summary).getAllByText("one.txt")).toHaveLength(2)
		expect(summary.textContent).toContain("two.txt")
		expect(summary.textContent).toContain("Disk full")
		expect(
			screen.getByRole("button", { name: "Upload" }).hasAttribute("disabled"),
		).toBe(false)
		fireEvent.click(
			screen.getByRole("button", { name: "Dismiss upload results" }),
		)
		expect(screen.queryByRole("status")).toBeNull()
	})

	it("reports all failed drops and replaces old results on a successful retry", async () => {
		render(<FileShareOverlay />)
		const zone = screen.getByLabelText("File explorer drop zone")
		const files = [new File([], "a.txt"), new File([], "b.txt")]
		mockUploadFile
			.mockRejectedValueOnce(null)
			.mockRejectedValueOnce(new Error("Offline"))
		fireEvent.drop(zone, { dataTransfer: { files } })
		const summary = await screen.findByRole("status")
		expect(summary.textContent).toContain("0 uploaded, 2 failed")
		expect(summary.textContent).toContain("Upload failed")
		expect(summary.textContent).toContain("Offline")
		mockUploadFile.mockResolvedValue("id")
		fireEvent.drop(zone, { dataTransfer: { files } })
		expect((await screen.findByRole("status")).textContent).toContain(
			"2 uploaded, 0 failed",
		)
		expect(screen.queryByText(/Offline/)).toBeNull()
	})

	it("queues another drop while a file is in flight and continues if the first fails", async () => {
		render(<FileShareOverlay />)
		const zone = screen.getByLabelText("File explorer drop zone")
		let failFirst!: (error: Error) => void
		mockUploadFile
			.mockImplementationOnce(
				() =>
					new Promise<string>((_, reject) => {
						failFirst = reject
					}),
			)
			.mockResolvedValueOnce("id")
		for (const name of ["a.txt", "b.txt"]) {
			fireEvent.drop(zone, { dataTransfer: { files: [new File([], name)] } })
		}
		expect(mockUploadFile).toHaveBeenCalledTimes(1)
		failFirst(new Error("Network error"))
		const summary = await screen.findByRole("status")
		expect(summary.textContent).toContain("1 uploaded, 1 failed")
		expect(summary.textContent).toContain("a.txt — Network error")
		expect(summary.textContent).toContain("b.txt — Uploaded")
		expect(mockUploadFile).toHaveBeenCalledTimes(2)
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
})
