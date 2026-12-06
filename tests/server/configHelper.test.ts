import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { validateUploadDir } from "@/utils/configHelper.ts"

const temporaryDirectories: string[] = []

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		fs.rmSync(directory, { recursive: true, force: true })
	}
})

describe("validateUploadDir", () => {
	it("accepts an existing writable child directory", () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-"))
		temporaryDirectories.push(directory)

		expect(validateUploadDir(directory)).toBe(path.resolve(directory))
	})

	it.each(["", os.homedir(), path.parse(process.cwd()).root])(
		"rejects unsafe directory %j",
		(directory) => {
			expect(validateUploadDir(directory)).toBeNull()
		},
	)

	it("rejects a missing path and a regular file", () => {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rein-upload-"))
		const file = path.join(directory, "file")
		fs.writeFileSync(file, "content")
		temporaryDirectories.push(directory)

		expect(validateUploadDir(path.join(directory, "missing"))).toBeNull()
		expect(validateUploadDir(file)).toBeNull()
	})
})
