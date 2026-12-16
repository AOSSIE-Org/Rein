import type { DirectoryItem } from "../contexts/FileShareContext"

export type AgeGroupKey = "recent" | "weekAgo" | "monthPlus"

export interface AgeGroup {
	key: AgeGroupKey
	items: DirectoryItem[]
}

export const MS_PER_DAY = 24 * 60 * 60 * 1000

const GROUP_ORDER: AgeGroupKey[] = ["recent", "weekAgo", "monthPlus"]

export function getAgeGroup(modifiedAt: number, now = Date.now()): AgeGroupKey {
	const ageMs = Math.max(0, now - modifiedAt)
	if (ageMs <= 7 * MS_PER_DAY) return "recent"
	if (ageMs <= 30 * MS_PER_DAY) return "weekAgo"
	return "monthPlus"
}

export function groupItemsByAge(
	items: DirectoryItem[],
	now = Date.now(),
): AgeGroup[] {
	const buckets: Record<AgeGroupKey, DirectoryItem[]> = {
		recent: [],
		weekAgo: [],
		monthPlus: [],
	}

	for (const item of items) {
		buckets[getAgeGroup(item.modifiedAt, now)].push(item)
	}

	return GROUP_ORDER.filter((key) => buckets[key].length > 0).map((key) => ({
		key,
		items: buckets[key],
	}))
}
