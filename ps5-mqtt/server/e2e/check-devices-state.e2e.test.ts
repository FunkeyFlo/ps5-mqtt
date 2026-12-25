import { FakeConsole, startFakeConsole } from "./support/fake-console"
import { readInvocations } from "./support/fixtures"
import { ServerHandle, startServer } from "./support/server-harness"

describe("check devices state polling (e2e)", () => {
  let ps5: FakeConsole
  let server: ServerHandle

  beforeAll(async () => {
    ps5 = await startFakeConsole("STANDBY")
    // Fast polling so the scenario doesn't need a long test timeout.
    server = await startServer({
      deviceStatus: "STANDBY",
      deviceCheckInterval: 300,
    })
  })

  afterAll(async () => {
    await server?.stop()
    await ps5?.stop()
  })

  test("picks up a status change without a set/power command", async () => {
    // Simulate the console having been turned on out-of-band (e.g. by a
    // controller): the periodic check should notice on its own, with no MQTT
    // command ever published by the test.
    ps5.setStatus("AWAKE")

    const state = await server.mqtt.waitForMessage(
      `ps5-mqtt/${server.deviceId}`,
      (payload) => typeof payload === "object" && payload.power === "AWAKE",
      15000,
    )

    expect(state).toMatchObject({ power: "AWAKE", device_status: "online" })
  })

  test("does not start playactor to poll the console", async () => {
    const before = ps5.pings()
    await new Promise((resolve) => setTimeout(resolve, 1500))

    expect(ps5.pings()).toBeGreaterThan(before)
    expect(readInvocations(server.fixtureDir)).toEqual([])
  })

  test("marks the console unavailable once checks start failing", async () => {
    ps5.setStatus(undefined)

    // Two failed checks of 15 s each.
    const state = await server.mqtt.waitForMessage(
      `ps5-mqtt/${server.deviceId}`,
      (payload) =>
        typeof payload === "object" && payload.device_status === "offline",
      45000,
    )

    expect(state).toMatchObject({ power: "UNKNOWN", device_status: "offline" })
  })

  test("still runs a power command at once while the console does not answer", async () => {
    // Polls follow each other within 300 ms, so a check is waiting right now
    // or about to.
    await new Promise((resolve) => setTimeout(resolve, 1000))

    const sentAt = Date.now()
    await server.mqtt.publish(
      `ps5-mqtt/${server.deviceId}/set/power`,
      "STANDBY",
    )
    await server.mqtt.waitForMessage(
      `ps5-mqtt/${server.deviceId}`,
      (payload) => typeof payload === "object" && payload.power === "STANDBY",
      15000,
    )

    expect(Date.now() - sentAt).toBeLessThan(5000)
  })
})
