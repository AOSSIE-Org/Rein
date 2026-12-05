import { EventEmitter } from "node:events"

process.env.REIN_DATA_DIR = process.env.REIN_FIFO_CONFIG_DIR
const { handleFileDownload } = await import(
	"../../../src/server/signalling/handlers/fileShare.ts"
)
class ChildResponse extends EventEmitter {
	headersSent = false
	statusCode = 0

	writeHead(status) {
		this.headersSent = true
		this.statusCode = status
		return this
	}

	end() {
		process.stdout.write(
			`${JSON.stringify({ type: "response", statusCode: this.statusCode })}\n`,
		)
	}

	destroy() {
		process.stdout.write(`${JSON.stringify({ type: "response-destroyed" })}\n`)
	}
}

const req = new EventEmitter()
req.url = `/api/files/download?path=${encodeURIComponent(process.env.REIN_FIFO_PATH)}`
req.headers = { host: "localhost" }
req.socket = { remoteAddress: "127.0.0.1" }

process.stdout.write(`${JSON.stringify({ type: "ready" })}\n`)

handleFileDownload(req, new ChildResponse()).then(() => {
	setImmediate(() => {
		process.stdout.write(
			`${JSON.stringify({ type: "event-loop-responsive" })}\n`,
		)
	})
})
