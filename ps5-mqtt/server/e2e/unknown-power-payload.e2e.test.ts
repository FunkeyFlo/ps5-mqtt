import { FakeConsole, startFakeConsole } from "./support/fake-console"
import { readInvocations } from "./support/fixtures"
import { ServerHandle, startServer } from "./support/server-harness"

const COMMANDS = ["AWAKE", "STANDBY"]

// What a script is likely to send instead of the two commands.
const LIKELY_PAYLOADS = [
  "ON",
  "OFF",
  "on",
  "off",
  "awake",
  "standby",
  "UNKNOWN",
  "",
  "0",
  "1",
  "true",
  "false",
  "null",
  "AWAKE\n",
  " STANDBY",
  '"AWAKE"',
  '{"power":"AWAKE"}',
]

const SEED = 41
const GENERATED_PAYLOADS = 200

/** The same numbers from 0 up to `limit` on every run (mulberry32). */
const createRandom = (seed: number) => (limit: number) => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * limit)
}

const EXTRA_CHARACTERS = [
  ..." \t\r\n\0\"'{}/#+_-09azAZ\u00e9\u0406\u200b\ufeff\u{1f3ae}",
]

const generatePayloads = (count: number, seed: number): string[] => {
  const random = createRandom(seed)
  const pick = <T>(values: T[]): T => values[random(values.length)]

  const nearMiss = (): string => {
    const command = pick(COMMANDS)
    const at = random(command.length)
    const before = command.slice(0, at)
    const after = command.slice(at + 1)
    return pick([
      before + command[at].toLowerCase() + after,
      before + after,
      before + pick(EXTRA_CHARACTERS) + after,
      before + pick(EXTRA_CHARACTERS) + command.slice(at),
      command + pick(EXTRA_CHARACTERS),
      pick(EXTRA_CHARACTERS) + command,
      command + pick(COMMANDS),
      JSON.stringify({ [pick(["power", "state", "mode"])]: command }),
    ])
  }
  const anyText = (): string =>
    Array.from({ length: random(40) }, () => pick(EXTRA_CHARACTERS)).join("")

  const payloads: string[] = []
  while (payloads.length < count) {
    const payload = random(3) === 0 ? anyText() : nearMiss()
    if (!COMMANDS.includes(payload)) {
      payloads.push(payload)
    }
  }
  return payloads
}

// A power command stops the polling, and only the end of its transition starts
// it again. A payload that begins no transition must not count as a command,
// or nothing that happens at the console is published until a restart.
describe("unknown set/power payloads (e2e)", () => {
  let ps5: FakeConsole
  let server: ServerHandle

  beforeAll(async () => {
    ps5 = await startFakeConsole("STANDBY")
    server = await startServer({
      deviceStatus: "STANDBY",
      deviceCheckInterval: 20,
      // Checks run one console after another, so a real one on this network
      // that is slow to answer would hold up the stand-in's.
      discoveryAddress: "127.0.0.1",
      logger: "@ha:ps5:mqtt",
    })
  })

  afterAll(async () => {
    await server?.stop()
    await ps5?.stop()
  })

  const waitUntilReceived = async (count: number) => {
    const line = `MQTT Message received ps5-mqtt/${server.deviceId}/set/power`
    const deadline = Date.now() + 5000
    while (server.log().split(line).length - 1 < count) {
      if (Date.now() > deadline) {
        throw new Error(`The server did not receive message ${count}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  test("keep the console's own changes coming in, and start nothing", async () => {
    const topic = `ps5-mqtt/${server.deviceId}`
    const payloads = [
      ...LIKELY_PAYLOADS,
      ...generatePayloads(GENERATED_PAYLOADS, SEED),
    ]

    for (const [index, payload] of payloads.entries()) {
      await server.mqtt.publish(`${topic}/set/power`, payload)
      await waitUntilReceived(index + 1)

      // Someone now changes the console by hand.
      const status = index % 2 === 0 ? "AWAKE" : "STANDBY"
      ps5.setStatus(status)
      await server.mqtt
        .waitForMessage(
          topic,
          (state) => typeof state === "object" && state.power === status,
          5000,
        )
        .catch((cause: unknown) => {
          throw new Error(
            `${status} was not published after payload ${JSON.stringify(payload)}`,
            { cause },
          )
        })

      // Taken for a command, a payload can publish that same status itself.
      const started = readInvocations(server.fixtureDir)
      expect({ payload, started }).toEqual({ payload, started: [] })
    }
  })
})
