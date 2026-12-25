import dgram from "dgram"
import { EventEmitter } from "events"

import { checkConsole } from "../check-console"

jest.mock("dgram")

const IP = "192.0.2.10"
const PS5_PORT = 9302
const PS4_PORT = 987

const answer = (statusLine: string) =>
  Buffer.from(
    [
      `HTTP/1.1 ${statusLine}`,
      "host-id:0123456789AB",
      "host-type:PS5",
      "host-name:PS5-123",
      "host-request-port:997",
      "device-discovery-protocol-version:00030010",
      "system-version:07020001",
      "",
    ].join("\n"),
  )

type SendCallback = (error: Error | null) => void

class FakeSocket extends EventEmitter {
  readonly pings: { message: string; port: number; address: string }[] = []
  closed = false
  sendError: Error | null = null

  send(message: Buffer, port: number, address: string, callback: SendCallback) {
    this.pings.push({ message: message.toString(), port, address })
    callback(this.sendError)
  }
  close() {
    if (this.closed) {
      throw new Error("Socket is already closed")
    }
    this.closed = true
  }
}

let socket: FakeSocket

beforeEach(() => {
  jest.useFakeTimers()
  socket = new FakeSocket()
  jest
    .mocked(dgram.createSocket)
    .mockReturnValue(socket as unknown as dgram.Socket)
})

afterEach(() => {
  jest.useRealTimers()
})

describe("checkConsole", () => {
  test("sends playactor's discovery ping for both console types", async () => {
    const check = checkConsole(IP)

    expect(socket.pings).toEqual([
      {
        message:
          "SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00030010\n",
        port: PS5_PORT,
        address: IP,
      },
      {
        message:
          "SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00020020\n",
        port: PS4_PORT,
        address: IP,
      },
    ])

    socket.emit("message", answer("200 Ok"), { address: IP })
    await check
  })

  test.each([
    ["200 Ok", "AWAKE"],
    ["620 Server Standby", "STANDBY"],
  ])("reads %s as %s and cleans up", async (statusLine, status) => {
    const check = checkConsole(IP)
    socket.emit("message", answer(statusLine), { address: IP })

    await expect(check).resolves.toBe(status)
    expect(socket.closed).toBe(true)
    expect(jest.getTimerCount()).toBe(0)
  })

  test("ignores other senders and packets that are not an answer", async () => {
    const check = checkConsole(IP)
    socket.emit("message", answer("200 Ok"), { address: "192.0.2.99" })
    socket.emit("message", Buffer.from("garbage"), { address: IP })
    socket.emit("message", Buffer.from("SRCH * HTTP/1.1\n"), { address: IP })
    expect(socket.closed).toBe(false)

    socket.emit("message", answer("620 Server Standby"), { address: IP })
    await expect(check).resolves.toBe("STANDBY")
  })

  test("pings again every 5 seconds and gives up after 15", async () => {
    const check = checkConsole(IP)
    const rejected = expect(check).rejects.toThrow(
      `No answer from the console at ${IP}`,
    )

    jest.advanceTimersByTime(14999)
    expect(socket.pings.filter(({ port }) => port === PS5_PORT)).toHaveLength(3)
    expect(socket.closed).toBe(false)

    jest.advanceTimersByTime(1)
    await rejected
    expect(socket.closed).toBe(true)
    expect(jest.getTimerCount()).toBe(0)
  })

  test("keeps trying after a failed send and names it when it gives up", async () => {
    socket.sendError = new Error("send ENETUNREACH")
    const recovering = checkConsole(IP)
    socket.sendError = null
    jest.advanceTimersByTime(5000)
    socket.emit("message", answer("200 Ok"), { address: IP })
    await expect(recovering).resolves.toBe("AWAKE")

    socket = new FakeSocket()
    socket.sendError = new Error("send ENETUNREACH")
    jest
      .mocked(dgram.createSocket)
      .mockReturnValue(socket as unknown as dgram.Socket)
    const failing = checkConsole(IP)
    const rejected = expect(failing).rejects.toThrow("send ENETUNREACH")
    jest.advanceTimersByTime(15000)
    await rejected
  })

  test("rejects on a socket error", async () => {
    const check = checkConsole(IP)
    socket.emit("error", new Error("EMFILE"))

    await expect(check).rejects.toThrow("EMFILE")
    expect(socket.closed).toBe(true)
  })
})
