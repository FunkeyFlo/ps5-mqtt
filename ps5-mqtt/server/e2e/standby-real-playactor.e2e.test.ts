import { FakeConsole, startFakeConsole } from "./support/fake-console"
import {
  FAKE_CREDENTIALS,
  FakeRemotePlay,
  startFakeRemotePlay,
} from "./support/fake-remote-play"
import { ServerHandle, startServer } from "./support/server-harness"

// https://github.com/FunkeyFlo/ps5-mqtt/issues/739
// Standby through the playactor the server really depends on, on the Node.js
// the add-on ships, against a stand-in for the console's ports.
describe("standby with the real playactor (e2e)", () => {
  let ps5: FakeConsole
  let remotePlay: FakeRemotePlay
  let server: ServerHandle

  beforeEach(async () => {
    ps5 = await startFakeConsole("AWAKE")
    remotePlay = await startFakeRemotePlay(ps5)
    server = await startServer({
      deviceStatus: "AWAKE",
      realPlayactorCredentials: FAKE_CREDENTIALS,
    })
  })

  afterEach(async () => {
    await server?.stop()
    await remotePlay?.stop()
    await ps5?.stop()
  })

  const powerOff = async (withinMs: number) => {
    await server.mqtt.publish(
      `ps5-mqtt/${server.deviceId}/set/power`,
      "STANDBY",
    )
    return server.mqtt.waitForMessage(
      `ps5-mqtt/${server.deviceId}`,
      (payload) => typeof payload === "object" && payload.power === "STANDBY",
      withinMs,
    )
  }

  test("a console that never answers the login goes off on the first attempt", async () => {
    // Sooner than the 25s standby timeout, so no second attempt can hide it.
    await expect(powerOff(15000)).resolves.toMatchObject({ power: "STANDBY" })

    expect(remotePlay.controlRequests()).toBe(1)
  })

  test("a console that refuses connections for a moment goes off", async () => {
    await remotePlay.refuseConnectionsFor(2000)

    await expect(powerOff(30000)).resolves.toMatchObject({ power: "STANDBY" })
  })

  test("a console that refuses the control connection once goes off", async () => {
    remotePlay.refuseAfterNextInit(3000)

    await expect(powerOff(30000)).resolves.toMatchObject({ power: "STANDBY" })
  })

  test.each([
    ["the control session", "80108bff"],
    ["a session while another is open", "80108b10"],
  ])("a console that rejects %s once goes off", async (_, reason) => {
    remotePlay.rejectNextControl(reason)

    await expect(powerOff(30000)).resolves.toMatchObject({ power: "STANDBY" })

    expect(remotePlay.controlRequests()).toBe(2)
  })
})
