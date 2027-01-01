import type { InputConfig } from "./types.ts"

export const DEFAULT_SCREEN_WIDTH = 1920
export const DEFAULT_SCREEN_HEIGHT = 1080
export const WHEEL_SCALE = 3
export const PINCH_PAN_THRESHOLD = 2
export const DEFAULT_CONFIG: InputConfig = {
	sensitivity: 1.0,
	invertScroll: false,
	acceleration: true,
	screenWidth: DEFAULT_SCREEN_WIDTH,
	screenHeight: DEFAULT_SCREEN_HEIGHT,
}
export const MAX_TEXT_LENGTH = 10000
export const MAX_COORD = 2000
export const MAX_COMBO_KEYS = 10
export const MAX_KEY_LENGTH = 50
export const MIN_SENSITIVITY = 0.1
export const MAX_SENSITIVITY = 10
export const MIN_SCREEN_DIMENSION = 1
export const MAX_SCREEN_DIMENSION = 16384

//used by utils for applying motion
export const ACCEL_THRESHOLD = 1
export const ACCEL_FACTOR = 0.8
export const ACCEL_EXPONENT = 1.2
export const ICE_PORT_MIN = 4000
export const ICE_PORT_MAX = 4050
export const RTP_HOST = "127.0.0.1"
export const RTP_PORT = 5004
export const RTP_PORT_AUDIO = 5006
export const RTP_HEADER_BYTES = 12
export const CAPTURE_STOP_DELAY_MS = 5_000

/** How long the Wayland portal may take to answer a call that needs no user input */
export const PORTAL_REPLY_TIMEOUT_MS = 5_000
/** Longer, for calls that start the portal or wait for the user */
export const PORTAL_REQUEST_TIMEOUT_MS = 30_000
export const GAMEPAD_AXIS_MAX = 32767

/** Wheel steps per pixel of change in pinch distance. */
export const ZOOM_SCALE = 0.5
/** Largest wheel step a single pinch event may produce. */
export const MAX_ZOOM_STEP = 5
/** A pause longer than this starts a new pinch and drops any leftover fraction. */
export const ZOOM_IDLE_RESET_MS = 300
