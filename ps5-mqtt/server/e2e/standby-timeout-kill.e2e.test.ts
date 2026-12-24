import { setFixture, waitForExit, waitForInvocation } from "./support/fixtures"
import { ServerHandle, startServer } from "./support/server-harness"

// https://github.com/FunkeyFlo/ps5-mqtt/issues/717
// `playactor standby` waits for the console to close the Remote Play socket
// and has no deadline of its own. When the last attempt stalls like that, the
// standby timeout has to end playactor itself: a process left running keeps
// the console's only control session, so the console stays awake and rejects
// every other session until that process is gone.
describe("standby timeout kill (e2e)", () => {
  let server: ServerHandle

  beforeAll(async () => {
    server = await startServer({ deviceStatus: "AWAKE" })
  })

  afterAll(async () => {
    await server?.stop()
  })

  test("leaves no playactor running after the last standby attempt stalls", async () => {
    const rejected = {
      exitCode: 1,
      stderr: "Registration error: 403: Forbidden: Other Error\n",
    }
    setFixture(server.fixtureDir, "standby", [
      rejected,
      rejected,
      { stallMs: 120000 },
    ])

    await server.mqtt.publish(
      `ps5-mqtt/${server.deviceId}/set/power`,
      "STANDBY",
    )

    // The first two attempts fail at once; the third follows the 10s and 30s
    // pauses between retries.
    const lastAttempt = await waitForInvocation(
      server.fixtureDir,
      "standby",
      3,
      50000,
    )

    // The 25s standby timeout ends it, long before its stall would.
    await expect(waitForExit(lastAttempt.pid, 35000)).resolves.toBeUndefined()
  }, 120000)
})
