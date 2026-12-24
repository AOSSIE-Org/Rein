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
import { snapshotPickedFile } from "@/utils/pickedFileSnapshot"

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

vi.mock("@/utils/pickedFileSnapshot", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/utils/pickedFileSnapshot")>()
	return {
		...actual,
		snapshotPickedFile: vi.fn(actual.snapshotPickedFile),
	}
})

const mockSnapshotPickedFile = vi.mocked(snapshotPickedFile)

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

	it("shows a localized error and cleans up when snapshotting fails", async () => {
		userAgentSpy.mockReturnValue(
			"Mozilla/5.0 (Linux; Android 15; 23090RA98G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36",
		)
		mockSnapshotPickedFile.mockRejectedValueOnce(new Error("read failed"))
		const consoleErrorSpy = vi
			.spyOn(console, "error")
			.mockImplementation(() => {})
		render(<FileShareOverlay />)

		const input = document.getElementById(
			"file-share-overlay-file-input",
		) as HTMLInputElement
		const file = new File(["unreadable"], "broken.jpg", {
			type: "image/jpeg",
		})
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
		const uploadButton = screen.getByRole("button", {
			name: "Upload",
		}) as HTMLButtonElement

		fireEvent.change(input)

		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toBe(
				"Could not read the selected file. Please pick it again.",
			)
			expect(mockUploadFile).not.toHaveBeenCalled()
			expect(uploadButton.disabled).toBe(false)
			expect(valueResetCount).toBe(1)
		})
		consoleErrorSpy.mockRestore()
	})

	it("uploads readable Android snapshots when another selected file cannot be read", async () => {
		userAgentSpy.mockReturnValue(
			"Mozilla/5.0 (Linux; Android 15; 23090RA98G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36",
		)
		mockSnapshotPickedFile.mockRejectedValueOnce(new Error("read failed"))
		mockUploadFile.mockResolvedValue("file-id")
		const consoleErrorSpy = vi
			.spyOn(console, "error")
			.mockImplementation(() => {})
		render(<FileShareOverlay />)

		const input = document.getElementById(
			"file-share-overlay-file-input",
		) as HTMLInputElement
		const readableFile = new File(["readable bytes"], "good.jpg", {
			type: "image/jpeg",
		})
		const unreadableFile = new File(["unreadable"], "broken.jpg", {
			type: "image/jpeg",
		})
		Object.defineProperty(input, "files", {
			value: [unreadableFile, readableFile],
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
		expect(uploadedFile).not.toBe(readableFile)
		expect(uploadedFile.name).toBe("good.jpg")
		expect(await readFileText(uploadedFile)).toBe("readable bytes")
		expect(screen.getByRole("alert").textContent).toBe(
			"Could not read the selected file. Please pick it again.",
		)
		consoleErrorSpy.mockRestore()
	})

	it("keeps upload disabled until all overlapping operations settle", async () => {
		const resolvers: Array<(value: string) => void> = []
		mockUploadFile.mockImplementation(
			() =>
				new Promise<string>((resolve) => {
					resolvers.push(resolve)
				}),
		)
		render(<FileShareOverlay />)

		const input = document.getElementById(
			"file-share-overlay-file-input",
		) as HTMLInputElement
		const file = new File(["picked"], "picked.txt", { type: "text/plain" })
		Object.defineProperty(input, "files", {
			value: [file],
			configurable: true,
		})
		Object.defineProperty(input, "value", {
			configurable: true,
			get: () => "",
			set: () => {},
		})
		const uploadButton = screen.getByRole("button", {
			name: "Upload",
		}) as HTMLButtonElement

		fireEvent.change(input)
		await waitFor(() => expect(mockUploadFile).toHaveBeenCalledTimes(1))
		expect(uploadButton.disabled).toBe(true)

		fireEvent.drop(screen.getByLabelText("File explorer drop zone"), {
			dataTransfer: {
				files: [new File(["dropped"], "dropped.txt", { type: "text/plain" })],
			},
		})
		await waitFor(() => expect(mockUploadFile).toHaveBeenCalledTimes(2))
		expect(uploadButton.disabled).toBe(true)

		await act(async () => {
			resolvers[1]("drop-id")
		})
		expect(uploadButton.disabled).toBe(true)

		await act(async () => {
			resolvers[0]("picker-id")
		})
		await waitFor(() => expect(uploadButton.disabled).toBe(false))
	})

	it("does not show a read error from an operation closed before it settled", async () => {
		userAgentSpy.mockReturnValue(
			"Mozilla/5.0 (Linux; Android 15; 23090RA98G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36",
		)
		let rejectSnapshot!: (reason?: unknown) => void
		mockSnapshotPickedFile.mockImplementationOnce(
			() =>
				new Promise<File>((_, reject) => {
					rejectSnapshot = reject
				}),
		)
		const consoleErrorSpy = vi
			.spyOn(console, "error")
			.mockImplementation(() => {})
		const { rerender } = render(<FileShareOverlay />)

		const input = document.getElementById(
			"file-share-overlay-file-input",
		) as HTMLInputElement
		Object.defineProperty(input, "files", {
			value: [new File(["pending"], "pending.jpg", { type: "image/jpeg" })],
			configurable: true,
		})
		Object.defineProperty(input, "value", {
			configurable: true,
			get: () => "",
			set: () => {},
		})
		fireEvent.change(input)
		await waitFor(() => expect(mockSnapshotPickedFile).toHaveBeenCalledTimes(1))

		mockContextValue = { ...mockContextValue, overlayOpen: false }
		rerender(<FileShareOverlay />)
		await act(async () => {
			rejectSnapshot(new Error("read failed"))
		})

		mockContextValue = { ...mockContextValue, overlayOpen: true }
		rerender(<FileShareOverlay />)
		expect(screen.queryByRole("alert")).toBeNull()
		expect(mockUploadFile).not.toHaveBeenCalled()
		consoleErrorSpy.mockRestore()
	})

	it("does not clear the input from an older picker operation", async () => {
		const resolvers: Array<(value: string) => void> = []
		mockUploadFile.mockImplementation(
			() =>
				new Promise<string>((resolve) => {
					resolvers.push(resolve)
				}),
		)
		render(<FileShareOverlay />)

		const input = document.getElementById(
			"file-share-overlay-file-input",
		) as HTMLInputElement
		let valueResetCount = 0
		Object.defineProperty(input, "value", {
			configurable: true,
			get: () => "",
			set: () => {
				valueResetCount += 1
			},
		})
		Object.defineProperty(input, "files", {
			value: [new File(["first"], "first.txt", { type: "text/plain" })],
			configurable: true,
		})
		fireEvent.change(input)
		await waitFor(() => expect(mockUploadFile).toHaveBeenCalledTimes(1))

		Object.defineProperty(input, "files", {
			value: [new File(["second"], "second.txt", { type: "text/plain" })],
			configurable: true,
		})
		fireEvent.change(input)
		await waitFor(() => expect(mockUploadFile).toHaveBeenCalledTimes(2))

		await act(async () => {
			resolvers[0]("first-id")
		})
		expect(valueResetCount).toBe(0)

		await act(async () => {
			resolvers[1]("second-id")
		})
		await waitFor(() => expect(valueResetCount).toBe(1))
	})
})
