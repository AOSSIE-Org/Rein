import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createServer } from "node:http"
import { once } from "node:events"
import { expect, it, vi } from "vitest"
import { handleFileBrowse } from "@/server/signalling/handlers/fileShare"

const config = vi.hoisted(() => ({ uploadDir: "" }))
vi.mock("@/utils/configHelper", () => ({
	getUploadDir: () => config.uploadDir,
}))
vi.mock("@/utils/logger", () => ({
	default: { error: vi.fn() },
}))

it("omits valid and broken directory links while preserving ordinary entries", async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "rein-browse-links-"))
	config.uploadDir = root
	const target = path.join(root, "RealFolder")
	const removedTarget = path.join(root, "RemovedFolder")
	const linkType = process.platform === "win32" ? "junction" : "dir"
	const server = createServer((req, res) => {
		void handleFileBrowse(req, res)
	})

	try {
		await fs.mkdir(target)
		await fs.mkdir(removedTarget)
		await fs.writeFile(path.join(root, "example.txt"), "example")
		await fs.symlink(target, path.join(root, "LinkedFolder"), linkType)
		await fs.symlink(removedTarget, path.join(root, "BrokenLink"), linkType)
		await fs.rmdir(removedTarget)
		if (process.platform !== "win32") {
			await fs.symlink(
				path.join(root, "example.txt"),
				path.join(root, "LinkedFile"),
			)
		}

		server.listen(0, "127.0.0.1")
		await once(server, "listening")
		const address = server.address()
		if (!address || typeof address === "string")
			throw new Error("Missing address")
		const response = await fetch(
			`http://127.0.0.1:${address.port}/api/files/browse`,
		)
		const body = await response.json()

		expect(response.status).toBe(200)
		expect(body.items).toEqual([
			expect.objectContaining({ name: "RealFolder", isDir: true }),
			expect.objectContaining({ name: "example.txt", isDir: false, size: 7 }),
		])
	} finally {
		server.closeAllConnections()
		if (server.listening)
			await new Promise<void>((resolve) => server.close(() => resolve()))
		await fs.rm(root, { recursive: true, force: true })
	}
})
