import { readInvocations, setFixture } from "./support/fixtures"
import { ServerHandle, startServer } from "./support/server-harness"

// https://github.com/FunkeyFlo/ps5-mqtt/issues/717
// The console rejects /sess/ctrl with 403 / 80108b10 ("Remote is already in
// use") while it still holds a Remote Play session whose client is gone, and
// accepts the same command once it lets go.
describe("standby while Remote Play is in use (e2e)", () => {
  let server: ServerHandle

  beforeAll(async () => {
    server = await startServer({ deviceStatus: "AWAKE" })
  })

  afterAll(async () => {
    await server?.stop()
  })

  test("retries standby when the console says Remote Play is in use once", async () => {
    setFixture(server.fixtureDir, "standby", [
      {
        exitCode: 1,
        stderr:
          "Error: Remote Play request failed: 403 Forbidden: Remote is already in use\n",
      },
      { exitCode: 0 },
    ])

    await server.mqtt.publish(
      `ps5-mqtt/${server.deviceId}/set/power`,
      "STANDBY",
    )

    // The first attempt fails at once; the retry follows after a 10s pause.
    const state = await server.mqtt.waitForMessage(
      `ps5-mqtt/${server.deviceId}`,
      (payload) => typeof payload === "object" && payload.power === "STANDBY",
      30000,
    )

    expect(state).toMatchObject({ power: "STANDBY" })
    const standbyCalls = readInvocations(server.fixtureDir).filter(
      (invocation) => invocation.subcommand === "standby",
    )
    expect(standbyCalls).toHaveLength(2)
  })
})
