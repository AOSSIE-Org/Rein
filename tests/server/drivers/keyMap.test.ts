import type { UinputDevice } from "@imxade/inject/linux"
import { describe, expect, it, vi } from "vitest"
import {
	EXTENDED_KEY_VKS,
	LINUX_KEY_MAP,
	VK_MAP,
	VK_TO_SCANCODE,
} from "@/server/drivers/keyMap.ts"
import {
	EV_KEY,
	KEY_PRESS,
	KEY_RELEASE,
} from "@/server/drivers/linux/constants.ts"
import { LinuxKeyboard } from "@/server/drivers/linux/keyboard.ts"

describe("Menu key mapping", () => {
	it.each(["menu", "contextmenu"])("maps %s on Linux and Windows", (name) => {
		expect(LINUX_KEY_MAP[name]).toBe(127)
		expect(VK_MAP[name]).toBe(0x5d)
	})

	it("sends the Windows Menu key as an extended key", () => {
		expect(VK_TO_SCANCODE[0x5d]).toBe(0x5d)
		expect(EXTENDED_KEY_VKS.has(0x5d)).toBe(true)
	})
})

describe("LinuxKeyboard Menu key", () => {
	it.each(["menu", "contextmenu"])(
		"presses and releases %s as KEY_COMPOSE (127)",
		(name) => {
			const device: Pick<UinputDevice, "emit" | "sync"> = {
				emit: vi.fn(),
				sync: vi.fn(),
			}
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

			new LinuxKeyboard(device).injectKey(name, "")

			expect(device.emit).toHaveBeenNthCalledWith(1, EV_KEY, 127, KEY_PRESS)
			expect(device.emit).toHaveBeenNthCalledWith(2, EV_KEY, 127, KEY_RELEASE)
			expect(device.emit).toHaveBeenCalledTimes(2)
			expect(warn).not.toHaveBeenCalled()
			warn.mockRestore()
		},
	)
})
