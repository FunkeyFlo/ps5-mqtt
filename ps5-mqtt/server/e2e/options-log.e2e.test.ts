import { defaultLogger, emptyLogger } from "./support/addon-logger"
import { FAKE_PSN_TOKENS, FakePsn, startFakePsn } from "./support/fake-psn"
import { ServerHandle, startServer } from "./support/server-harness"

const MQTT_PASSWORD = "Kestrel-41-harbor"
const NPSSO = "Zt4mQ9xLr2VbN7cKfW1sHj8PdYg3TuEa6RoXiC5vBnM0qSkDwUeJhGlAyFpI2OzT"

const OPTIONS = {
  mqtt: {
    host: "localhost",
    port: "1883",
    user: "mqttuser",
    pass: MQTT_PASSWORD,
  },
  include_ps4_devices: false,
  psn_accounts: [{ username: "MyPsnUser", npsso: NPSSO }],
}

// People paste the add-on log into public issues. An NPSSO signs in to the PSN
// account it belongs to, and so do the tokens PSN hands out for it.
describe("the secrets in the options (e2e)", () => {
  let psn: FakePsn
  let server: ServerHandle

  beforeEach(async () => {
    psn = await startFakePsn()
  })

  afterEach(async () => {
    await server?.stop()
    await psn?.stop()
  })

  test("stay out of the log when the logger option is left empty", async () => {
    server = await startServer({
      logger: emptyLogger(),
      optionsFile: JSON.stringify(OPTIONS),
      fakePsnUrl: psn.url,
    })
    await server.stop()

    expect(psn.signIns).toEqual([`npsso=${NPSSO}`])
    expect(server.log()).toContain("Connected to MQTT Broker!")
    expect(server.log()).not.toContain(MQTT_PASSWORD)
    expect(server.log()).not.toContain(NPSSO)
    expect(server.log()).not.toContain(FAKE_PSN_TOKENS.access_token)
    expect(server.log()).not.toContain(FAKE_PSN_TOKENS.refresh_token)
  })

  // JSON.parse quotes the ten characters after a mistake, so look for the start
  // of the password. src/__tests__/config-log.test.ts covers the other mistakes.
  test("stay out of the log when the password lacks its quotes, which is not valid JSON", async () => {
    server = await startServer({
      logger: defaultLogger(),
      optionsFile: JSON.stringify(OPTIONS, null, 2).replace(
        `"${MQTT_PASSWORD}"`,
        MQTT_PASSWORD,
      ),
      fakePsnUrl: psn.url,
    })
    await server.stop()

    expect(server.log()).toContain("not valid JSON")
    expect(server.log()).not.toContain(MQTT_PASSWORD.slice(0, 5))
    expect(server.log()).not.toContain(NPSSO)
  })

  // Node.js prints the text it could not parse when a mistake stops the server.
  test("stay out of the log when PSN_ACCOUNTS has a comma too many, which is not valid JSON", async () => {
    server = await startServer({
      logger: defaultLogger(),
      psnAccounts: `[{"username": "MyPsnUser", "npsso":"${NPSSO}",}]`,
      fakePsnUrl: psn.url,
    })
    await server.stop()

    expect(server.log()).toContain("PSN_ACCOUNTS is not valid JSON")
    expect(server.log()).not.toContain(NPSSO)
  })

  test("stay out of the log when the NPSSO is pasted with a line break in it", async () => {
    const [start, end] = [NPSSO.slice(0, 40), NPSSO.slice(40)]
    server = await startServer({
      logger: emptyLogger(),
      optionsFile: JSON.stringify({
        ...OPTIONS,
        psn_accounts: [{ username: "MyPsnUser", npsso: `${start}\n${end}` }],
      }),
      fakePsnUrl: psn.url,
    })
    await server.stop()

    expect(server.log()).toContain("Account 'MyPsnUser' retrieval failed")
    expect(server.log()).not.toContain(start)
    expect(server.log()).not.toContain(end)
  })
})
