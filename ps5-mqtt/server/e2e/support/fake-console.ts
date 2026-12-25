import dgram from "dgram"

// The port a PS5 answers discovery pings on.
const PS5_DISCOVERY_PORT = 9302

const STATUS_LINES = {
  AWAKE: "HTTP/1.1 200 Ok",
  STANDBY: "HTTP/1.1 620 Server Standby",
}

export interface FakeConsole {
  /** What the console answers from now on; `undefined` is no answer at all. */
  setStatus(status: keyof typeof STATUS_LINES | undefined): void
  /** Discovery pings received so far. */
  pings(): number
  stop(): Promise<void>
}

/**
 * Stand-in for a PS5 on 127.0.0.1 that answers the server's discovery pings,
 * so a device check crosses a real UDP socket.
 */
export async function startFakeConsole(
  initialStatus: keyof typeof STATUS_LINES,
): Promise<FakeConsole> {
  let status: keyof typeof STATUS_LINES | undefined = initialStatus
  let pingCount = 0

  const socket = dgram.createSocket("udp4")
  socket.on("message", (message, sender) => {
    if (!message.toString().startsWith("SRCH ")) {
      return
    }
    pingCount++
    if (status === undefined) {
      return
    }
    const answer = [
      STATUS_LINES[status],
      "host-id:0123456789AB",
      "host-type:PS5",
      "host-name:PS5-e2e",
      "host-request-port:997",
      "device-discovery-protocol-version:00030010",
      "system-version:07020001",
      "",
    ].join("\n")
    socket.send(answer, sender.port, sender.address)
  })

  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject)
    socket.bind(PS5_DISCOVERY_PORT, "127.0.0.1", resolve)
  })

  return {
    setStatus(next) {
      status = next
    },
    pings: () => pingCount,
    stop: () => new Promise((resolve) => socket.close(() => resolve())),
  }
}
