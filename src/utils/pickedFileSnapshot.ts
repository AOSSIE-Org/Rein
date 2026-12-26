const ANDROID_USER_AGENT = /Android/i
const CHROMIUM_USER_AGENT = /Chrome|Chromium|SamsungBrowser/i

/**
 * Android Chromium's photo picker returns files backed by a synthetic FUSE
 * provider whose modification time can change between selection and upload.
 * Chromium then aborts the upload with net::ERR_UPLOAD_FILE_CHANGED.
 * See https://issues.chromium.org/issues/586133901.
 */
export function isAndroidChromium(userAgent: string): boolean {
	return (
		ANDROID_USER_AGENT.test(userAgent) && CHROMIUM_USER_AGENT.test(userAgent)
	)
}

function readFileBytes(file: File): Promise<ArrayBuffer> {
	if (typeof file.arrayBuffer === "function") {
		return file.arrayBuffer()
	}
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => {
			if (reader.result instanceof ArrayBuffer) {
				resolve(reader.result)
			} else {
				reject(new Error("Unexpected file reader result"))
			}
		}
		reader.onerror = () =>
			reject(reader.error ?? new Error("Failed to read picked file"))
		reader.readAsArrayBuffer(file)
	})
}

/**
 * Copies a picked file immediately into Chromium-owned Blob storage so later
 * reads do not re-stat the Android picker's unstable file handle. Reading from
 * a streamed Response can spill large blobs to disk instead of retaining the
 * whole file in JS heap memory.
 */
export async function snapshotPickedFile(file: File): Promise<File> {
	const bytes =
		typeof file.stream === "function" && typeof Response !== "undefined"
			? await new Response(file.stream()).blob()
			: new Blob([await readFileBytes(file)], { type: file.type })

	return new File([bytes], file.name, {
		type: file.type,
		lastModified: file.lastModified,
	})
}
