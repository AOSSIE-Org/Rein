import { describe, expect, it } from "vitest"
import { mapDisplayCoordsToVirtualDesktop } from "@/server/drivers/windows/virtualDesktop.ts"

describe("mapDisplayCoordsToVirtualDesktop", () => {
	it("maps coordinates when the secondary display is to the left of primary", () => {
		const primaryAndLeftDesktop = {
			left: -1920,
			top: 0,
			width: 3840,
			height: 1080,
		}
		const leftMonitor = { left: -1920, top: 0, width: 1920, height: 1080 }

		expect(
			mapDisplayCoordsToVirtualDesktop(
				0,
				0,
				1920,
				1080,
				leftMonitor,
				primaryAndLeftDesktop,
			),
		).toEqual({ absX: 0, absY: 0 })

		expect(
			mapDisplayCoordsToVirtualDesktop(
				960,
				540,
				1920,
				1080,
				leftMonitor,
				primaryAndLeftDesktop,
			),
		).toEqual({ absX: 16384, absY: 32768 })
	})

	it("maps coordinates when the secondary display is above primary", () => {
		const stackedDesktop = {
			left: 0,
			top: -1080,
			width: 1920,
			height: 2160,
		}
		const topMonitor = { left: 0, top: -1080, width: 1920, height: 1080 }

		expect(
			mapDisplayCoordsToVirtualDesktop(
				960,
				540,
				1920,
				1080,
				topMonitor,
				stackedDesktop,
			),
		).toEqual({ absX: 32768, absY: 16384 })
	})

	it("maps coordinates when displays have different resolutions", () => {
		const mixedDesktop = {
			left: 0,
			top: 0,
			width: 3200,
			height: 1080,
		}
		const secondary720p = { left: 1920, top: 0, width: 1280, height: 720 }

		expect(
			mapDisplayCoordsToVirtualDesktop(
				1920,
				1080,
				1920,
				1080,
				secondary720p,
				mixedDesktop,
			),
		).toEqual({ absX: 65535, absY: 43690 })
	})
})
