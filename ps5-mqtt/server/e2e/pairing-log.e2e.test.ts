import fs from "fs"
import path from "path"

import type { IDiscoveredDevice } from "playactor/dist/discovery/model"

import { FakeConsole, startFakeConsole } from "./support/fake-console"
import {
  FAKE_PIN,
  FAKE_REGISTRATION,
  FakePairing,
  startFakePairing,
} from "./support/fake-pairing"
import { ServerHandle, startServer } from "./support/server-harness"

const ADDON_CONFIG = path.resolve(
  __dirname,
  "../../../add-ons/ps5-mqtt/config.yaml",
)

const defaultLogger = (): string => {
  const [, logger] =
    /^ {2}logger: "(.+)"$/m.exec(fs.readFileSync(ADDON_CONFIG, "utf8")) ?? []
  if (!logger) {
    throw new Error(`No default logger in ${ADDON_CONFIG}`)
  }
  return logger
}

// People paste the add-on log into public issues, and these keys let anyone on
// the console's network control it.
describe("pairing through the web UI (e2e)", () => {
  let ps5: FakeConsole
  let pairing: FakePairing
  let server: ServerHandle

  beforeEach(async () => {
    ps5 = await startFakeConsole("AWAKE")
    pairing = await startFakePairing()
    server = await startServer({
      logger: defaultLogger(),
      discoveryAddress: "127.0.0.1",
      fakePsnUrl: pairing.psnUrl,
    })
  })

  afterEach(async () => {
    await server?.stop()
    await pairing?.stop()
    await ps5?.stop()
  })

  test("saves the console's keys without writing them to the log", async () => {
    const discovered = await fetch(`${server.webUrl}/api/discover`)
    const { devices } = (await discovered.json()) as {
      devices: IDiscoveredDevice[]
    }

    const connected = await fetch(`${server.webUrl}/api/connect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        device: devices[0],
        url: "https://remoteplay.dl.playstation.net/remoteplay/redirect?code=e2e",
        pin: FAKE_PIN,
      }),
    })
    expect(connected.status).toBe(201)

    const saved = JSON.parse(fs.readFileSync(server.credentialPath, "utf8"))
    expect(saved["0123456789AB"]).toMatchObject({
      // PS5-RegistKey is the text "00112233" in hex; this is that number.
      "user-credential": "1122867",
      registration: FAKE_REGISTRATION,
    })

    await server.stop()
    expect(server.log()).toContain("Enter PIN here>")
    expect(server.log()).not.toContain(FAKE_REGISTRATION["RP-Key"])
    expect(server.log()).not.toContain(FAKE_REGISTRATION["PS5-RegistKey"])
    expect(server.log()).not.toContain("1122867")
  })
})
