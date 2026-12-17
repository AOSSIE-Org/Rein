import { describe, expect, it } from "vitest"

import { uploaderLabel } from "../../../src/server/signalling/handlers/fileShare.ts"

describe("uploaderLabel", () => {
	it("labels loopback uploads as coming from the host", () => {
		expect(uploaderLabel("127.0.0.1")).toBe("host")
		expect(uploaderLabel("::1")).toBe("host")
		expect(uploaderLabel("::ffff:127.0.0.1")).toBe("host")
	})

	it("labels LAN uploads as coming from the remote client", () => {
		expect(uploaderLabel("192.168.1.24")).toBe("remote")
		expect(uploaderLabel("10.0.0.5")).toBe("remote")
	})

	it("does not claim the host when the address is unknown", () => {
		expect(uploaderLabel(undefined)).toBe("remote")
		expect(uploaderLabel(null)).toBe("remote")
	})
})
