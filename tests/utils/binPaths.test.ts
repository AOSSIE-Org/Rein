import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { resolveBundledBin, resolveProjectRoot } from "../../src/utils/binPaths"

describe("binPaths utilities", () => {
	const originalResourcesPath = (
		process as unknown as { resourcesPath?: string }
	).resourcesPath

	const moduleDir = path.resolve(import.meta.dirname, "../../src/utils")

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
			// Skip src/utils (moduleDir), place package.json in two higher ancestors
			const nearerAncestor = path.resolve(moduleDir, "..")
			const fartherAncestor = path.resolve(moduleDir, "../..")
			const nearerPkg = path.join(nearerAncestor, "package.json")
			const fartherPkg = path.join(fartherAncestor, "package.json")

			vi.spyOn(fs, "existsSync").mockImplementation((target) => {
				const p = String(target)
				return p === nearerPkg || p === fartherPkg
			})

			expect(resolveProjectRoot()).toBe(nearerAncestor)
		})

		it("falls back to process.cwd() when package.json is not found within 10 parent levels", () => {
			const fakeCwd = path.join("D:", "custom", "cwd")
			vi.spyOn(process, "cwd").mockReturnValue(fakeCwd)
			vi.spyOn(fs, "existsSync").mockReturnValue(false)

			expect(resolveProjectRoot()).toBe(fakeCwd)
		})
	})

	describe("resolveBundledBin", () => {
		it("prioritizes process.resourcesPath/bin/<subdir>/<filename> over unwrapped path", () => {
			const resPath = path.join("C:", "Program Files", "Rein", "resources")
			;(process as unknown as { resourcesPath?: string }).resourcesPath =
				resPath
			const wrapped = path.join(
				resPath,
				"bin",
				"gstreamer",
				"gst-launch-1.0.exe",
			)
			const unwrapped = path.join(resPath, "gstreamer", "gst-launch-1.0.exe")

			// Both candidates exist — the wrapped bin/ path must win
			vi.spyOn(fs, "existsSync").mockImplementation((target) => {
				const p = String(target)
				return p === wrapped || p === unwrapped
			})

			expect(resolveBundledBin("gstreamer", "gst-launch-1.0.exe")).toBe(wrapped)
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

		it("resolves from <projectRoot>/bin/<subdir>/<filename> before cwd fallback", () => {
			delete (process as unknown as { resourcesPath?: string }).resourcesPath
			const projectRoot = path.resolve(moduleDir, "../..")
			const differentCwd = path.join("D:", "other", "working-dir")
			const pkgJson = path.join(projectRoot, "package.json")
			const projectBin = path.join(
				projectRoot,
				"bin",
				"gstreamer",
				"gst-launch",
			)
			const cwdBin = path.join(differentCwd, "bin", "gstreamer", "gst-launch")

			vi.spyOn(process, "cwd").mockReturnValue(differentCwd)
			vi.spyOn(fs, "existsSync").mockImplementation((target) => {
				const p = String(target)
				return p === pkgJson || p === projectBin || p === cwdBin
			})

			expect(resolveBundledBin("gstreamer", "gst-launch")).toBe(projectBin)
		})

		it("returns null when the binary does not exist in any candidate location", () => {
			delete (process as unknown as { resourcesPath?: string }).resourcesPath
			vi.spyOn(fs, "existsSync").mockReturnValue(false)

			expect(resolveBundledBin("gstreamer", "missing-bin")).toBeNull()
		})
	})
})
