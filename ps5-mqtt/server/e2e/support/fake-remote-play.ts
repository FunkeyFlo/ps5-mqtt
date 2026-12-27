import crypto from "crypto"
import net from "net"

import type { FakeConsole } from "./fake-console"

// The port a PS5 serves Remote Play sessions on.
const REMOTE_PLAY_PORT = 9295

const PACKET_LOGIN = 0x05
const PACKET_STANDBY = 0x50

/** Credentials in the shape playactor saves them, with made-up keys. */
export const FAKE_CREDENTIALS = {
  "0123456789AB": {
    "app-type": "r",
    "auth-type": "R",
    "client-type": "vr",
    "user-credential": "1234567890",
    accountId: "1234567890",
    registration: {
      "AP-Name": "PS5",
      "PS5-RegistKey": "3030313132323333",
      "RP-KeyType": "2",
      "RP-Key": "00112233445566778899aabbccddeeff",
    },
  },
} as const

export interface FakeRemotePlay {
  /** `/sess/ctrl` requests received so far. */
  controlRequests(): number
  /** Answer the next `/sess/ctrl` with this rejection instead of a session. */
  rejectNextControl(applicationReason: string): void
  /** Refuse connections for this long, as a closed port does. */
  refuseConnectionsFor(durationMs: number): Promise<void>
  /** The same, starting once the next `/sess/init` is answered. */
  refuseAfterNextInit(durationMs: number): void
  stop(): Promise<void>
}

const head = (lines: string[]): string =>
  `HTTP/1.1 ${lines.join("\r\n")}\r\n\r\n`

/**
 * Stand-in for the Remote Play side of a PS5 on 127.0.0.1. It opens a control
 * session, never answers a login, and goes to rest mode when told to.
 */
export async function startFakeRemotePlay(
  console: FakeConsole,
): Promise<FakeRemotePlay> {
  let controlCount = 0
  let nextRejection: string | undefined
  let refuseAfterInitMs: number | undefined
  const sockets = new Set<net.Socket>()

  const onConnection = (socket: net.Socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => undefined)

    let received = Buffer.alloc(0)
    let inSession = false
    socket.on("data", (chunk) => {
      received = Buffer.concat([received, chunk as Buffer])

      if (!inSession) {
        const end = received.indexOf("\r\n\r\n")
        if (end < 0) {
          return
        }
        const request = received.subarray(0, end).toString()
        received = received.subarray(end + 4)

        if (request.includes("/rp/sess/init")) {
          socket.write(
            head([
              "200 OK",
              "Content-Length: 0",
              `RP-Nonce: ${crypto.randomBytes(16).toString("base64")}`,
            ]),
          )
          if (refuseAfterInitMs !== undefined) {
            stopListeningFor(refuseAfterInitMs)
            refuseAfterInitMs = undefined
          }
          return
        }

        controlCount++
        if (nextRejection !== undefined) {
          socket.write(
            head([
              "403 Forbidden",
              "Content-Length: 0",
              `RP-Application-Reason: ${nextRejection}`,
            ]),
          )
          nextRejection = undefined
          return
        }
        socket.write(
          head([
            "200 OK",
            "Content-Length: 0",
            // Encrypted on a real console; playactor only logs it.
            `RP-Server-Type: ${crypto.randomBytes(16).toString("base64")}`,
          ]),
        )
        inSession = true
      }

      // Packets: payload length (4 bytes), type (2), flags (2), payload.
      while (inSession && received.length >= 8) {
        const length = 8 + received.readUInt32BE(0)
        if (received.length < length) {
          return
        }
        const type = received.readUInt16BE(4)
        received = received.subarray(length)
        if (type === PACKET_LOGIN) {
          continue
        }
        if (type === PACKET_STANDBY) {
          console.setStatus("STANDBY")
          socket.end()
        }
      }
    })
  }

  let server: net.Server | undefined
  const listen = () =>
    new Promise<void>((resolve, reject) => {
      server = net.createServer(onConnection)
      server.once("error", reject)
      server.listen(REMOTE_PLAY_PORT, "127.0.0.1", resolve)
    })
  const close = () =>
    new Promise<void>((resolve) => {
      sockets.forEach((socket) => socket.destroy())
      server?.close(() => resolve())
      server = undefined
    })
  let reopen: NodeJS.Timeout | undefined
  const stopListeningFor = (durationMs: number) => {
    server?.close()
    server = undefined
    reopen = setTimeout(() => void listen(), durationMs)
  }
  await listen()

  return {
    controlRequests: () => controlCount,
    rejectNextControl(applicationReason) {
      nextRejection = applicationReason
    },
    async refuseConnectionsFor(durationMs) {
      await close()
      stopListeningFor(durationMs)
    },
    refuseAfterNextInit(durationMs) {
      refuseAfterInitMs = durationMs
    },
    async stop() {
      clearTimeout(reopen)
      if (server) {
        await close()
      }
    },
  }
}
