import fs from "fs"
import os from "os"
import path from "path"

import { runPlayactor } from "../run-playactor"

// Holds the e2e suite's stand-in for the playactor CLI; a fixture with
// `stallMs` makes it wait silently, the way `playactor standby` waits for the
// console to close the Remote Play socket.
const FAKE_PLAYACTOR_DIR = path.resolve(
  __dirname,
  "../../../e2e/fake-playactor",
)

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe("runPlayactor", () => {
  let fixtureDir: string

  beforeEach(() => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "run-playactor-"))
  })

  afterEach(() => {
    fs.rmSync(fixtureDir, { recursive: true, force: true })
  })

  // https://github.com/FunkeyFlo/ps5-mqtt/issues/717
  // A standby that outlasted its timeout kept running and kept the console's
  // only control session, so the console stayed awake.
  test("kills playactor itself when the timeout runs out", () => {
    fs.writeFileSync(
      path.join(fixtureDir, "standby.json"),
      JSON.stringify({ stallMs: 60000 }),
    )

    // By name, as the server calls it: a shell reads the command, and would
    // split a full path at a space in the checkout's path.
    const run = runPlayactor("playactor standby --ip 127.0.0.1", 1000, {
      ...process.env,
      PATH: `${FAKE_PLAYACTOR_DIR}${path.delimiter}${process.env.PATH ?? ""}`,
      PLAYACTOR_FIXTURE_DIR: fixtureDir,
    })

    const [{ pid }] = fs
      .readFileSync(path.join(fixtureDir, "invocations.log"), "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { pid: number })
    expect(run.timedOut).toBe(true)
    expect(isRunning(pid)).toBe(false)
  })
})
