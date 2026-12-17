import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { resolveBundledBin, resolveProjectRoot } from "../../src/utils/binPaths"

describe("binPaths utilities", () => {
	const originalResourcesPath = (
		process as unknown as { resourcesPath?: string }
	).resourcesPath

	afterEach(() => {
		vi.restoreAllMocks()
		if (originalResourcesPath === undefined) {
			delete (process as unknown as { resourcesPath?: string }).resourcesPath
		} else {
			;(process as unknown as { resourcesPath?: string }).resourcesPath =
				originalResourcesPath
		}
	})

	describe("resolveProjectRoot", () => {
		it("returns the nearest ancestor directory containing package.json", () => {
			vi.spyOn(fs, "existsSync").mockImplementation((target) => {
				return String(target).endsWith(`${path.sep}package.json`)
			})

			const root = resolveProjectRoot()
			expect(fs.existsSync).toHaveBeenCalled()
			expect(typeof root).toBe("string")
			expect(root.length).toBeGreaterThan(0)
		})

		it("falls back to process.cwd() when package.json is not found within 10 parent levels", () => {
			const fakeCwd = path.join("D:", "custom", "cwd")
			vi.spyOn(process, "cwd").mockReturnValue(fakeCwd)
			vi.spyOn(fs, "existsSync").mockReturnValue(false)

			expect(resolveProjectRoot()).toBe(fakeCwd)
		})
	})

	describe("resolveBundledBin", () => {
		it("prioritizes process.resourcesPath/bin/<subdir>/<filename> in Electron builds", () => {
			const resPath = path.join("C:", "Program Files", "Rein", "resources")
			;(process as unknown as { resourcesPath?: string }).resourcesPath =
				resPath
			const expected = path.join(
				resPath,
				"bin",
				"gstreamer",
				"gst-launch-1.0.exe",
			)

			vi.spyOn(fs, "existsSync").mockImplementation(
				(target) => String(target) === expected,
			)

			expect(resolveBundledBin("gstreamer", "gst-launch-1.0.exe")).toBe(
				expected,
			)
		})

		it("falls back to process.resourcesPath/<subdir>/<filename> when bin/ wrapper is absent", () => {
			const resPath = path.join("C:", "Program Files", "Rein", "resources")
			;(process as unknown as { resourcesPath?: string }).resourcesPath =
				resPath
			const expected = path.join(resPath, "gstreamer", "gst-launch-1.0.exe")

			vi.spyOn(fs, "existsSync").mockImplementation(
				(target) => String(target) === expected,
			)

			expect(resolveBundledBin("gstreamer", "gst-launch-1.0.exe")).toBe(
				expected,
			)
		})

		it("resolves from <projectRoot>/bin/<subdir>/<filename> during local development", () => {
			delete (process as unknown as { resourcesPath?: string }).resourcesPath
			const fakeRoot = path.join("D:", "reinAossie", "Rein")
			const pkgJson = path.join(fakeRoot, "package.json")
			const expectedBin = path.join(fakeRoot, "bin", "gstreamer", "gst-launch")

			vi.spyOn(process, "cwd").mockReturnValue(fakeRoot)
			vi.spyOn(fs, "existsSync").mockImplementation((target) => {
				const p = String(target)
				return p === pkgJson || p === expectedBin
			})

			expect(resolveBundledBin("gstreamer", "gst-launch")).toBe(expectedBin)
		})

		it("returns null when the binary does not exist in any candidate location", () => {
			delete (process as unknown as { resourcesPath?: string }).resourcesPath
			vi.spyOn(fs, "existsSync").mockReturnValue(false)

			expect(resolveBundledBin("gstreamer", "missing-bin")).toBeNull()
		})
	})
})
