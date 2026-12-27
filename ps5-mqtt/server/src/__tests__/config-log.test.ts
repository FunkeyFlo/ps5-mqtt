import createDebugger from "debug"
import fs from "fs"
import os from "os"
import path from "path"
import { format } from "util"

import { getAppConfig } from "../config"

const MQTT_PASSWORD = "Kestrel-41-harbor"
const NPSSO = "Zt4mQ9xLr2VbN7cKfW1sHj8PdYg3TuEa6RoXiC5vBnM0qSkDwUeJhGlAyFpI2OzT"

const OPTIONS_FILE = JSON.stringify(
  {
    mqtt: {
      host: "192.168.0.132",
      port: "1883",
      user: "mqttuser",
      pass: MQTT_PASSWORD,
    },
    device_check_interval: 5000,
    include_ps4_devices: false,
    psn_accounts: [{ username: "MyPsnUser", npsso: NPSSO }],
    frontendPort: "8645",
  },
  null,
  2,
)

const PSN_ACCOUNTS = `[{"username": "MyPsnUser", "npsso":"${NPSSO}"}]`

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** `text` cut short, with one character left out or one too many, anywhere. */
const withMistake = (text: string): string[] =>
  Array.from(text, (_, at) => [
    text.slice(0, at),
    text.slice(0, at) + text.slice(at + 1),
    ...Array.from(
      `,:"'}]x\n`,
      (extra) => text.slice(0, at) + extra + text.slice(at),
    ),
  ])
    .flat()
    // An empty variable counts as one that is not set.
    .filter((broken) => broken !== "" && !isJson(broken))

const pieces = (secret: string): string[] =>
  Array.from({ length: secret.length - 4 }, (_, i) => secret.slice(i, i + 5))

const SECRET_PIECES = [...pieces(MQTT_PASSWORD), ...pieces(NPSSO)]

// People who run the server in Docker write these by hand, and paste its log
// into public issues.
describe("options that are not valid JSON", () => {
  const { log } = createDebugger
  const env = { ...process.env }
  let dir: string
  let logged: string[]

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps5-mqtt-config-"))
    process.env.CONFIG_PATH = path.join(dir, "options.json")
    fs.writeFileSync(process.env.CONFIG_PATH, "{}")
    createDebugger.log = (...args) => logged.push(format(...args))
    createDebugger.enable("@ha:ps5:*")
  })

  afterEach(() => {
    createDebugger.disable()
    createDebugger.log = log
    process.env = { ...env }
    fs.rmSync(dir, { recursive: true })
  })

  test.each([
    [
      "the options file",
      OPTIONS_FILE,
      (text: string) => fs.writeFileSync(process.env.CONFIG_PATH, text),
    ],
    [
      "PSN_ACCOUNTS",
      PSN_ACCOUNTS,
      (text: string) => {
        process.env.PSN_ACCOUNTS = text
      },
    ],
  ])(
    "show no secret in the log, wherever the mistake in %s is",
    (_, options, configure) => {
      const failures = withMistake(options).filter((broken) => {
        logged = []
        configure(broken)
        getAppConfig()
        const output = logged.join("\n")
        return (
          !output.includes("not valid JSON") ||
          SECRET_PIECES.some((piece) => output.includes(piece))
        )
      })

      expect(failures.slice(0, 3)).toEqual([])
    },
  )
})
