import fs from "fs"
import path from "path"

export type PlayactorSubcommand = "wake" | "standby" | "check"

export interface PlayactorResponse {
  exitCode?: number
  stdout?: string
  stderr?: string
  /** Keep running this long, writing nothing, before answering. */
  stallMs?: number
}

export interface Invocation {
  subcommand: string
  argv: string[]
  pid: number
}

/**
 * Configure the response the fake `playactor` returns for a given subcommand.
 * Written before publishing the MQTT command that triggers the invocation.
 * Pass an array to script one response per invocation, in call order (the
 * last entry repeats).
 */
export function setFixture(
  fixtureDir: string,
  subcommand: PlayactorSubcommand,
  response: PlayactorResponse | PlayactorResponse[],
): void {
  const withDefaults = (entry: PlayactorResponse) => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
    ...entry,
  })
  fs.writeFileSync(
    path.join(fixtureDir, `${subcommand}.json`),
    JSON.stringify(
      Array.isArray(response)
        ? response.map(withDefaults)
        : withDefaults(response),
    ),
  )
}

/** Read every fake-playactor invocation recorded so far, in call order. */
export function readInvocations(fixtureDir: string): Invocation[] {
  const logPath = path.join(fixtureDir, "invocations.log")
  if (!fs.existsSync(logPath)) {
    return []
  }
  return fs
    .readFileSync(logPath, "utf-8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Invocation)
}

const POLL_INTERVAL_MS = 100

/**
 * Resolve with the `count`th invocation of `subcommand` once the fake has
 * recorded it.
 */
export async function waitForInvocation(
  fixtureDir: string,
  subcommand: PlayactorSubcommand,
  count: number,
  timeoutMs: number,
): Promise<Invocation> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const calls = readInvocations(fixtureDir).filter(
      (invocation) => invocation.subcommand === subcommand,
    )
    if (calls.length >= count) {
      return calls[count - 1]
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for playactor ${subcommand} call ${count} ` +
          `(saw ${calls.length})`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve once the process `pid` has exited; reject if it is still running
 * after `timeoutMs`.
 */
export async function waitForExit(
  pid: number,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (isRunning(pid)) {
    if (Date.now() > deadline) {
      throw new Error(`playactor process ${pid} still running`)
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }
}
