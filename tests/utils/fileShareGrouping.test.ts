import { describe, expect, it } from "vitest"
import type { DirectoryItem } from "@/contexts/FileShareContext"
import {
	getAgeGroup,
	groupItemsByAge,
	MS_PER_DAY,
} from "@/utils/fileShareGrouping"

function makeItem(name: string, modifiedAt: number): DirectoryItem {
	return {
		name,
		path: `/tmp/${name}`,
		isDir: false,
		size: 100,
		mimeType: "text/plain",
		modifiedAt,
	}
}

describe("getAgeGroup", () => {
	const now = 1_700_000_000_000

	it("classifies recent items (<= 7 days) and future timestamps as recent", () => {
		expect(getAgeGroup(now, now)).toBe("recent")
		expect(getAgeGroup(now + 60_000, now)).toBe("recent")
		expect(getAgeGroup(now - 7 * MS_PER_DAY, now)).toBe("recent")
	})

	it("classifies items between > 7 days and <= 30 days as weekAgo", () => {
		expect(getAgeGroup(now - 7 * MS_PER_DAY - 1, now)).toBe("weekAgo")
		expect(getAgeGroup(now - 30 * MS_PER_DAY, now)).toBe("weekAgo")
	})

	it("classifies items > 30 days as monthPlus", () => {
		expect(getAgeGroup(now - 30 * MS_PER_DAY - 1, now)).toBe("monthPlus")
		expect(getAgeGroup(now - 90 * MS_PER_DAY, now)).toBe("monthPlus")
	})
})

describe("groupItemsByAge", () => {
	const now = 1_700_000_000_000

	it("preserves incoming order within each group and omits empty buckets", () => {
		const items = [
			makeItem("r1", now - MS_PER_DAY),
			makeItem("m1", now - 40 * MS_PER_DAY),
			makeItem("r2", now - 2 * MS_PER_DAY),
			makeItem("m2", now - 60 * MS_PER_DAY),
		]

		const grouped = groupItemsByAge(items, now)
		expect(grouped.map((g) => g.key)).toEqual(["recent", "monthPlus"])
		const byKey = new Map(grouped.map((g) => [g.key, g.items]))
		expect(byKey.get("recent")?.map((i) => i.name)).toEqual(["r1", "r2"])
		expect(byKey.get("monthPlus")?.map((i) => i.name)).toEqual(["m1", "m2"])
	})
})
