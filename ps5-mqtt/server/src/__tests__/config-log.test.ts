import createDebugger from "debug"
import fs from "fs"
import os from "os"
import path from "path"
import { format } from "util"

import { getAppConfig } from "../config"

const MQTT_PASSWORD = "Kestrel-41-harbor"
const NPSSO = "Zt4mQ9xLr2VbN7cKfW1sHj8PdYg3TuEa6RoXiC5vBnM0qSkDwUeJhGlAyFpI2OzT"

const OPTIONS = JSON.stringify(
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

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** The file cut short, one character left out, or one too many, at `at`. */
const mistakesAt = (at: number): string[] => [
  OPTIONS.slice(0, at),
  OPTIONS.slice(0, at) + OPTIONS.slice(at + 1),
  ...Array.from(
    `,:"'}]x\n`,
    (extra) => OPTIONS.slice(0, at) + extra + OPTIONS.slice(at),
  ),
]

const pieces = (secret: string): string[] =>
  Array.from({ length: secret.length - 4 }, (_, i) => secret.slice(i, i + 5))

const SECRET_PIECES = [...pieces(MQTT_PASSWORD), ...pieces(NPSSO)]

// People who run the server in Docker write this file by hand, and paste its
// log into public issues.
describe("an options file that is not valid JSON", () => {
  const { log } = createDebugger
  const { CONFIG_PATH } = process.env
  let dir: string
  let logged: string[]

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps5-mqtt-config-"))
    process.env.CONFIG_PATH = path.join(dir, "options.json")
    createDebugger.log = (...args) => logged.push(format(...args))
    createDebugger.enable("@ha:ps5:*")
  })

  afterEach(() => {
    createDebugger.disable()
    createDebugger.log = log
    if (CONFIG_PATH === undefined) {
      delete process.env.CONFIG_PATH
    } else {
      process.env.CONFIG_PATH = CONFIG_PATH
    }
    fs.rmSync(dir, { recursive: true })
  })

  test("shows none of its secrets in the log, wherever the mistake is", () => {
    const broken = Array.from(OPTIONS, (_, at) => mistakesAt(at))
      .flat()
      .filter((text) => !isJson(text))

    const failures = broken.filter((text) => {
      logged = []
      fs.writeFileSync(process.env.CONFIG_PATH, text)
      getAppConfig()
      const output = logged.join("\n")
      return (
        !output.includes("not valid JSON") ||
        SECRET_PIECES.some((piece) => output.includes(piece))
      )
    })

    expect(failures.slice(0, 3)).toEqual([])
  })
})
