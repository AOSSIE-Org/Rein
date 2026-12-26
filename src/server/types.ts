export interface TouchContact {
	id: number
	x: number
	y: number
	state: "down" | "move" | "up"
}

export interface InputConfig {
	sensitivity: number
	invertScroll: boolean
	acceleration: boolean
	screenWidth: number
	screenHeight: number
}

export type MouseButton = "left" | "right" | "middle"
export type GamepadButtonId =
	| "a"
	| "b"
	| "x"
	| "y"
	| "lb"
	| "rb"
	| "lt"
	| "rt"
	| "start"
	| "select"
	| "dpad-up"
	| "dpad-down"
	| "dpad-left"
	| "dpad-right"
	| "ls"
	| "rs"

type BaseMessage = {
	dx?: number
	dy?: number
	config?: Partial<InputConfig>
	key?: string
	keys?: string[]
	pos?: "HOLD" | "RELEASE" | ""
	text?: string
	delta?: number
	contacts?: TouchContact[]
	axis?: "ls" | "rs"
	ax?: number
	ay?: number
}

export type InputMessage = BaseMessage &
	(
		| { type: "move" }
		| { type: "paste" }
		| { type: "copy" }
		| { type: "click"; button: MouseButton; press: boolean }
		// Touchscreen tap-to-click: x/y are normalised [0,1] ratios of the remote screen
		| {
				type: "absoluteClick"
				button: MouseButton
				press: boolean
				x: number
				y: number
		  }
		| { type: "scroll" }
		| { type: "key" }
		| { type: "text" }
		| { type: "zoom" }
		| { type: "combo" }
		| { type: "touch" }
		// Gamepad: button press / release
		| { type: "gamepad"; button: GamepadButtonId; press: boolean }
		// Gamepad: analog stick axis update (continuous, sent on every pointer move)
		| { type: "gamepad-axis" }
	)

// Throw only if no write succeeded. "ok" confirms both axes.
// Linux can also confirm X alone or fail to sync already written events.
export type MouseMoveResult =
	| "ok"
	| "x-only"
	| { unsyncedX: boolean; unsyncedY: boolean }

export type PlatformInjector = {
	updateConfig(config: Partial<InputConfig>): void
	injectMouseMove(dx: number, dy: number): MouseMoveResult
	// Move cursor to absolute position; x/y are pixel coordinates on the remote screen
	injectMouseAbsolute(x: number, y: number): void
	injectMouseButton(button: "left" | "right" | "middle", isDown: boolean): void
	injectMouseWheel(dx: number, dy: number): void
	injectKey(key: string, pos?: string): void
	injectCombo(keys: string[]): void
	injectText(text: string): void
	injectTouch(contacts: NonNullable<InputMessage["contacts"]>): void
	injectGamepadButton(button: string, isDown: boolean): void
	injectGamepadAxis(axis: "ls" | "rs", ax: number, ay: number): void
	// Optional: platforms without a virtual gamepad leave this out.
	isGamepadAvailable?(): boolean
	destroy(): void
}
