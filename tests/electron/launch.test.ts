import { EventEmitter } from "node:events"
import { createRequire } from "node:module"
import { describe, expect, it, vi } from "vitest"

const require = createRequire(import.meta.url)
const { buildLaunchConfig, launchElectron } =
	require("../../electron/launch.cjs") as {
		buildLaunchConfig: (
			argv?: string[],
			baseEnv?: Record<string, string | undefined>,
		) => { args: string[]; env: Record<string, string | undefined> }
		launchElectron: (
			argv: string[],
			baseEnv: Record<string, string | undefined>,
			spawnFn: (
				bin: string,
				args: string[],
				opts: { stdio: string; env: Record<string, string | undefined> },
			) => EventEmitter & { killed: boolean; kill: (sig?: string) => void },
			proc: EventEmitter & { exit: (code: number) => void },
		) => EventEmitter
	}

describe("electron/launch.cjs", () => {
	it("removes ELECTRON_RUN_AS_NODE and preserves other env vars", () => {
		const { args, env } = buildLaunchConfig([], {
			ELECTRON_RUN_AS_NODE: "1",
			PATH: "/usr/bin",
		})
		expect(args).toEqual(["."])
		expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
		expect(env.PATH).toBe("/usr/bin")
		expect(env.VITE_DEV_SERVER_URL).toBeUndefined()
	})

	it("sets default VITE_DEV_SERVER_URL when --dev is passed and strips --dev", () => {
		const { args, env } = buildLaunchConfig(
			["--dev", "--remote-debugging-port=9222"],
			{},
		)
		expect(args).toEqual([".", "--remote-debugging-port=9222"])
		expect(env.VITE_DEV_SERVER_URL).toBe("http://localhost:3000")
	})

	it("respects an existing VITE_DEV_SERVER_URL in --dev mode", () => {
		const { env } = buildLaunchConfig(["--dev"], {
			VITE_DEV_SERVER_URL: "http://localhost:5173",
		})
		expect(env.VITE_DEV_SERVER_URL).toBe("http://localhost:5173")
	})

	it("forwards SIGINT/SIGTERM to child and exits with 0 on normal exit", () => {
		const child = Object.assign(new EventEmitter(), {
			killed: false,
			kill: vi.fn(),
		})
		const proc = Object.assign(new EventEmitter(), {
			exit: vi.fn(),
		})
		const spawnFn = vi.fn(() => child)

		launchElectron(["--foo"], { ELECTRON_RUN_AS_NODE: "1" }, spawnFn, proc)

		expect(spawnFn).toHaveBeenCalledWith(
			expect.any(String),
			[".", "--foo"],
			expect.objectContaining({
				stdio: "inherit",
				env: expect.not.objectContaining({ ELECTRON_RUN_AS_NODE: "1" }),
			}),
		)

		proc.emit("SIGINT", "SIGINT")
		proc.emit("SIGTERM", "SIGTERM")
		expect(child.kill).toHaveBeenCalledWith("SIGINT")
		expect(child.kill).toHaveBeenCalledWith("SIGTERM")

		child.emit("exit", 0)
		expect(proc.exit).toHaveBeenCalledWith(0)
	})

	it("exits with nonzero fallback (1) when child exits with null (signal termination)", () => {
		const child = Object.assign(new EventEmitter(), {
			killed: false,
			kill: vi.fn(),
		})
		const proc = Object.assign(new EventEmitter(), {
			exit: vi.fn(),
		})

		launchElectron([], {}, () => child, proc)
		child.emit("exit", null)
		expect(proc.exit).toHaveBeenCalledWith(1)
	})
})
