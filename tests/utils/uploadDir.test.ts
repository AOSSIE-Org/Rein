import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { validateUploadDir } from "../../src/utils/configHelper.ts"

describe("validateUploadDir", () => {
	let dir: string

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "rein-uploaddir-"))
	})

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true })
	})

	it("accepts an existing writable directory", () => {
		const result = validateUploadDir(dir)
		expect(result).toEqual({ ok: true, value: path.resolve(dir) })
	})

	it("accepts a directory that does not exist yet and creates it", () => {
		const target = path.join(dir, "nested", "shared")
		const result = validateUploadDir(target)
		expect(result).toEqual({ ok: true, value: path.resolve(target) })
		expect(fs.statSync(target).isDirectory()).toBe(true)
	})

	it("rejects empty and whitespace-only values", () => {
		expect(validateUploadDir("")).toMatchObject({ ok: false })
		expect(validateUploadDir("   ")).toMatchObject({ ok: false })
	})

	it("rejects a relative path", () => {
		expect(validateUploadDir("ReinShared")).toMatchObject({
			ok: false,
			error: "Shared directory must be an absolute path",
		})
	})

	it("rejects the filesystem root", () => {
		const root = path.parse(path.resolve(dir)).root
		expect(validateUploadDir(root)).toMatchObject({
			ok: false,
			error: "Shared directory cannot be a filesystem root",
		})
	})

	it("rejects the home directory itself", () => {
		expect(validateUploadDir(os.homedir())).toMatchObject({
			ok: false,
			error: "Shared directory cannot be your home directory",
		})
	})

	it("rejects a path that exists but is a file", () => {
		const file = path.join(dir, "not-a-dir.txt")
		fs.writeFileSync(file, "x")
		expect(validateUploadDir(file)).toMatchObject({
			ok: false,
			error: "Shared directory is not a directory",
		})
	})

	it("rejects a NUL byte", () => {
		expect(validateUploadDir(`${dir}\0x`)).toMatchObject({ ok: false })
	})

	it("rejects a directory the process cannot write to", () => {
		// Root can write anywhere, so the assertion is meaningless there.
		if (process.getuid?.() === 0 || os.platform() === "win32") return
		const readOnly = path.join(dir, "read-only")
		fs.mkdirSync(readOnly)
		fs.chmodSync(readOnly, 0o500)
		try {
			expect(validateUploadDir(readOnly)).toMatchObject({
				ok: false,
				error: "Shared directory is not writable",
			})
		} finally {
			fs.chmodSync(readOnly, 0o700)
		}
	})
})
