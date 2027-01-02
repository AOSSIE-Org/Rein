import { Check } from "lucide-react"
import type { FC } from "react"
import { i18n, t } from "../../utils/i18n"

export interface ThemeEntry {
	value: keyof typeof i18n.en.themePicker.themes
	isDark: boolean
}

// All supported themes. Add new custom themes here — the preview renders
// automatically by applying data-theme to each card div.
export const THEME_LIST: ThemeEntry[] = [
	{ value: "dracula", isDark: true },
	{ value: "night", isDark: true },
	{ value: "sunset", isDark: true },
	{ value: "forest", isDark: true },
	{ value: "cupcake", isDark: false },
	{ value: "nord", isDark: false },
	{ value: "lofi", isDark: false },
	{ value: "lemonade", isDark: false },
]

interface ThemePickerProps {
	value: string
	onChange: (theme: string) => void
}

const ThemePicker: FC<ThemePickerProps> = ({ value, onChange }) => {
	return (
		<div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
			{THEME_LIST.map((entry) => {
				const isSelected = value === entry.value
				const label = i18n.en.themePicker.themes[entry.value] ?? entry.value
				return (
					<button
						type="button"
						key={entry.value}
						data-theme={entry.value}
						onClick={() => onChange(entry.value)}
						title={label}
						aria-label={t("themePicker", "selectTheme", { theme: label })}
						aria-pressed={isSelected}
						className={[
							"relative flex flex-col gap-1.5 p-2.5 rounded-xl cursor-pointer border transition-colors duration-150 w-full min-w-0 items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
							isSelected
								? "bg-base-200 border-primary"
								: "bg-base-100 border-base-300 hover:border-base-content/30",
						].join(" ")}
					>
						{/* Color swatch row showing primary/secondary/accent/neutral */}
						<div className="flex w-full gap-0.5 rounded-md overflow-hidden h-5">
							<div className="flex-1 bg-primary" />
							<div className="flex-1 bg-secondary" />
							<div className="flex-1 bg-accent" />
							<div className="flex-1 bg-neutral" />
						</div>
						{/* Theme name */}
						<span className="text-xs font-semibold text-base-content truncate w-full text-center">
							{label}
						</span>
						{isSelected && (
							<span
								aria-hidden="true"
								className="absolute -top-1.5 -right-1.5 size-5 bg-primary text-primary-content rounded-full flex items-center justify-center"
							>
								<Check size={12} strokeWidth={3} />
							</span>
						)}
					</button>
				)
			})}
		</div>
	)
}

export default ThemePicker
