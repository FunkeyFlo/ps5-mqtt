import dgram from "dgram"
import {
  DeviceStatus,
  DiscoveryMessageType,
  DiscoveryVersions,
} from "playactor/dist/discovery/model"
import { parseMessage } from "playactor/dist/discovery/messages"
import { formatDiscoveryMessage } from "playactor/dist/protocol"
import { wakePortsByType } from "playactor/dist/waker/udp"

// The same budget and ping interval as `playactor check --timeout 15000`.
const DEFAULT_TIMEOUT_MS = 15000
const DEFAULT_PING_INTERVAL_MS = 5000

const SEARCH_PINGS = (["PS5", "PS4"] as const).map((type) => ({
  port: wakePortsByType[type],
  message: formatDiscoveryMessage({
    type: DiscoveryMessageType.SRCH,
    version: DiscoveryVersions[type],
  }),
}))

export interface CheckConsoleOptions {
  timeoutMillis?: number
  pingIntervalMillis?: number
}

/**
 * Ask the console at `ip` for its power state, with the same discovery ping
 * `playactor check` sends, but from this process. Starting the CLI for every
 * poll costs two node start-ups (shelljs' helper and playactor), and
 * `sh.exec` blocks the whole server until the check ends: 15 seconds per poll
 * for a console that is off the network.
 *
 * Each check has its own socket rather than going through playactor's
 * Discovery. That one sends without a callback, so a failed send (no route
 * while the network is down, for one) is an "error" event nobody listens for,
 * which would end the server.
 */
export function checkConsole(
  ip: string,
  {
    timeoutMillis = DEFAULT_TIMEOUT_MS,
    pingIntervalMillis = DEFAULT_PING_INTERVAL_MS,
  }: CheckConsoleOptions = {},
): Promise<DeviceStatus> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4")
    let lastSendError: Error | undefined

    const finish = (settle: () => void) => {
      clearInterval(pingTimer)
      clearTimeout(timeout)
      socket.close()
      settle()
    }

    const ping = () => {
      for (const { port, message } of SEARCH_PINGS) {
        // A failed send is not final: the next ping may get through.
        socket.send(message, port, ip, (error) => {
          lastSendError = error ?? undefined
        })
      }
    }

    socket.on("message", (message, sender) => {
      if (sender.address !== ip) {
        return
      }
      const status = parseStatus(message)
      if (status) {
        finish(() => resolve(status))
      }
    })
    socket.once("error", (error) => finish(() => reject(error)))

    const pingTimer = setInterval(ping, pingIntervalMillis)
    const timeout = setTimeout(
      () =>
        finish(() =>
          reject(
            new Error(
              `No answer from the console at ${ip}` +
                (lastSendError ? ` (${lastSendError.message})` : "") +
                ". If this error continues, it is likely powered off or " +
                "unreachable - it will not be available until it is in " +
                "either rest mode/powered on and reachable.",
            ),
          ),
        ),
      timeoutMillis,
    )
    ping()
  })
}

function parseStatus(message: Buffer): DeviceStatus | undefined {
  try {
    const { type, status } = parseMessage(message)
    return type === DiscoveryMessageType.DEVICE
      ? (status as DeviceStatus | undefined)
      : undefined
  } catch {
    return undefined // not a discovery answer
  }
}
