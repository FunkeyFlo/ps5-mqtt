import { spawnSync } from "child_process"
import createDebugger from "debug"
import path from "path"
import sh from "shelljs"

import type { Device } from "../redux/types"
import { buildPassCodeArg } from "../util/pass-code"
import { runPlayactor } from "./run-playactor"

const debug = createDebugger("@ha:ps5:playactor")

export interface PlayactorClientSettings {
  credentialStoragePath: string
  loginPasscode?: string
  allowPs4Devices?: boolean
  /**
   * Pauses between standby attempts when the console rejects the Remote Play
   * control session (see `isControlSessionRejection`), says Remote Play is
   * already in use, or playactor does not complete (see
   * `PlayactorKilledError`). One entry per retry, so the default allows three
   * attempts in total. Overridable for tests.
   */
  standbyRetryDelaysMs?: readonly number[]
}

// Standby requires a full Remote Play handshake (discovery, session init,
// login, passcode, then the standby request itself), which can take much
// longer than a simple wake. The timeout that kills playactor must safely
// exceed the sum of the discovery/connect timeouts below so a slow but healthy
// handshake isn't killed mid-flight.
// https://github.com/FunkeyFlo/ps5-mqtt/issues/675
const STANDBY_DISCOVERY_TIMEOUT_MS = 10000
const STANDBY_CONNECT_TIMEOUT_MS = 10000
// playactor's own budget is discovery plus connect; the kill timeout gets 5 s
// more, the same margin as for check and wake below, so playactor normally
// ends by itself.
const STANDBY_TIMEOUT_MS =
  STANDBY_DISCOVERY_TIMEOUT_MS + STANDBY_CONNECT_TIMEOUT_MS + 5000

// The kill timeout exceeds playactor's own, so playactor normally ends by
// itself: within its budget it finds the console, sends WAKEUP and waits for
// AWAKE; when that wait runs out it reports `Device didn't wake in time`
// itself (see WakeUnconfirmedError).
const WAKE_DISCOVERY_TIMEOUT_MS = 5000
const WAKE_TIMEOUT_MS = WAKE_DISCOVERY_TIMEOUT_MS + 5000

// playactor's message when the WAKEUP packet went out but the console did not
// report AWAKE within --timeout (Waker.deviceAwakened in playactor).
const WAKE_NOT_CONFIRMED_STDERR = "Device didn't wake in time"

// `playactor check` gives up on its own after its discovery timeout. The
// shelljs timeout must exceed it (plus node start-up of the shelljs helper
// and of playactor): when shelljs fires first it kills only its helper, and
// the still-running playactor is orphaned to PID 1 and never reaped. With an
// unreachable console that was one zombie per poll (15s check + 5s interval).
// https://github.com/FunkeyFlo/ps5-mqtt/issues/420
const CHECK_DISCOVERY_TIMEOUT_MS = 15000
const CHECK_SHELLJS_TIMEOUT_MS = CHECK_DISCOVERY_TIMEOUT_MS + 5000

// https://github.com/FunkeyFlo/ps5-mqtt/issues/701
// The console intermittently answers `/sie/ps5/rp/sess/init` and then rejects
// `/sie/ps5/rp/sess/ctrl` with `403` and `rp-application-reason: 80108bff`
// (playactor reports it as "Registration error: 403: Forbidden: Other Error";
// 80108bff is not a code playactor knows, it falls into its catch-all). In
// the report the same command succeeded when repeated two minutes later, so
// the whole `playactor standby` (fresh discovery, fresh session nonce, fresh
// ctrl request) is repeated a bounded number of times with a growing pause.
// Why the console rejects the session is not established; the pauses are a
// guess at "long enough for a console that has just woken to settle".
//
// https://github.com/FunkeyFlo/ps5-mqtt/issues/712
// The first standby after a wake also often stalls until the timeout kills it,
// while sending the same command again straight away succeeds. That kill is
// retried with the same pauses.
//
// https://github.com/FunkeyFlo/ps5-mqtt/issues/717
// After the client holding the session is gone, such as a standby the timeout
// killed, the console can go on rejecting `/sess/ctrl` with `403` and
// `rp-application-reason: 80108b10` ("Remote is already in use") for a while.
// Both reporters found standby working 20-30s after restarting the add-on,
// which the pauses already span, so that rejection is retried with them too.
const DEFAULT_STANDBY_RETRY_DELAYS_MS: readonly number[] = [10000, 30000]

// Every playactor child gets the shim from ./preload.ts (built next to
// index.js). Appended to NODE_OPTIONS, not replacing it: under Yarn PnP it
// already carries the PnP loader the child needs to resolve `playactor`.
// https://github.com/FunkeyFlo/ps5-mqtt/issues/678
const PLAYACTOR_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_OPTIONS: [
    process.env.NODE_OPTIONS,
    `--require "${path.join(__dirname, "playactor-preload.js")}"`,
  ]
    .filter(Boolean)
    .join(" "),
}

// Matches the failure `playactor` prints when `/sess/ctrl` is rejected with a
// reason code it has no specific message for. Other 403 reasons (invalid PIN,
// Remote Play crashed, ...) carry their own text and, apart from
// `REMOTE_IN_USE`, are not retried: repeating those cannot help.
const CONTROL_SESSION_REJECTION =
  /Registration error: 403: Forbidden: Other Error/

const REMOTE_IN_USE =
  /Registration error: 403: Forbidden: Remote is already in use/

const failureMatches = (error: unknown, pattern: RegExp): boolean =>
  typeof error === "string"
    ? pattern.test(error)
    : error instanceof Error && pattern.test(error.message)

export const isControlSessionRejection = (error: unknown): boolean =>
  failureMatches(error, CONTROL_SESSION_REJECTION)

/**
 * Reduce a playactor failure to one short line that is safe to log: only the
 * first line, with anything hex-key shaped (Remote Play registration keys and
 * nonces are long hex strings) masked, and bounded in length.
 */
export const summarizeFailure = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error)
  return (
    text
      .split(/\r?\n/)
      .find((line) => line.trim() !== "")
      ?.replace(/\b[0-9a-fA-F]{16,}\b/g, "<redacted>")
      .trim()
      .slice(0, 200) ?? "no output"
  )
}

/**
 * Thrown by `wake` when the WAKEUP packet was sent but AWAKE was not seen in
 * time: playactor either reported `Device didn't wake in time` itself or did
 * not complete (the timeout or a signal killed it, or it exited non-zero
 * without stderr).
 * `playactor wake` sends the WAKEUP packet first and only then waits for the
 * console to report AWAKE, so a console that takes longer than that to come up
 * looks like a failure although it is waking.
 * https://github.com/FunkeyFlo/ps5-mqtt/issues/701
 */
export class WakeUnconfirmedError extends Error {
  constructor(outcome: string) {
    super(
      `playactor wake ${outcome} before the console reported AWAKE. The ` +
        "wake signal was already sent, so the console may still be waking; " +
        "its state is reconciled by the next device check.",
    )
    this.name = "WakeUnconfirmedError"
  }
}

/**
 * Thrown when playactor does not complete: the timeout or a signal killed it,
 * or it exited non-zero without writing to stderr. Nothing is known about how
 * far the command got, so only idempotent commands (standby) may be repeated
 * on it.
 */
export class PlayactorKilledError extends Error {
  constructor(outcome: string) {
    super(`playactor ${outcome} without completing`)
    this.name = "PlayactorKilledError"
  }
}

/**
 * Kill any `playactor standby|wake` still running against `ip`.
 *
 * `playactor standby` has no deadline once its session is open (it waits for
 * the console to close the socket), so a leftover one holds the console's
 * single Remote Play control session. The console then answers every later
 * attempt with `403: Other Error` (control session rejected) and finally
 * `403: Remote is already in use`.
 * https://github.com/FunkeyFlo/ps5-mqtt/issues/717
 *
 * The timeout in `runPlayactor` kills playactor itself, so normally nothing
 * is left here. This stays for a process that kill cannot reach, such as one
 * a `playactor` wrapper script started as its own child.
 *
 * Power commands are serialized and `check` is a different sub-command, so
 * nothing legitimate matches. The `[p]` keeps pkill from matching itself.
 */
export const reapOrphanedPowerCommands = (ip: string): void => {
  if (!/^[0-9a-fA-F:.]+$/.test(ip)) {
    return
  }
  const result = spawnSync(
    "pkill",
    ["-f", `[p]layactor (standby|wake) --ip ${ip}( |$)`],
    { stdio: "ignore" },
  )
  if (result.status === 0) {
    debug(`killed orphaned playactor power command(s) for ${ip}`)
  }
}

const delayMillis = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Thin wrapper around the `playactor` CLI. Centralizes the command building,
 * process invocation, and result parsing that used to be duplicated inline
 * across the turn-on/turn-off/check sagas, giving those sagas a single mockable
 * seam. Behavior (flags, timeouts, error semantics, JSON parsing) is preserved
 * exactly as it was in the sagas.
 */
export interface PlayactorClient {
  wake(ip: string): Promise<void>
  standby(ip: string): Promise<void>
  check(ip: string): Promise<Device>
}

export function createPlayactorClient({
  credentialStoragePath,
  loginPasscode,
  allowPs4Devices,
  standbyRetryDelaysMs = DEFAULT_STANDBY_RETRY_DELAYS_MS,
}: PlayactorClientSettings): PlayactorClient {
  // Ignore non-PS5 devices during discovery when PS4 devices are excluded,
  // shaving discovery latency off the timeout budget below.
  const devicePs5Arg = allowPs4Devices === false ? " --ps5" : ""

  const buildWakeCommand = (ip: string): string =>
    `playactor wake --ip ${ip}` +
    ` --timeout ${WAKE_DISCOVERY_TIMEOUT_MS}` +
    ` --connect-timeout 5000 --no-open-urls --no-auth` +
    buildPassCodeArg(loginPasscode) +
    devicePs5Arg +
    ` -c ${credentialStoragePath}`

  const buildStandbyCommand = (ip: string): string =>
    `playactor standby --ip ${ip}` +
    ` --timeout ${STANDBY_DISCOVERY_TIMEOUT_MS}` +
    ` --connect-timeout ${STANDBY_CONNECT_TIMEOUT_MS} --no-open-urls --no-auth` +
    buildPassCodeArg(loginPasscode) +
    devicePs5Arg +
    ` -c ${credentialStoragePath}`

  const buildCheckCommand = (ip: string): string =>
    `playactor check --ip ${ip} --machine-friendly` +
    ` --timeout ${CHECK_DISCOVERY_TIMEOUT_MS}` +
    ` --connect-timeout 10000 --no-open-urls --no-auth` +
    ` -c ${credentialStoragePath}`

  // wake/standby share identical run + error handling; only the sub-command,
  // the timeout and the error for a run that did not complete differ.
  const runPowerCommand = async (
    command: string,
    timeoutMs: number,
    incomplete: (outcome: string) => Error,
    isIncompleteStderr: (stderr: string) => boolean = () => false,
  ): Promise<void> => {
    const { status, signal, stdout, stderr, timedOut } = runPlayactor(
      command,
      timeoutMs,
      PLAYACTOR_ENV,
    )

    // Whatever playactor wrote before the timeout killed it, it did not
    // complete.
    if (timedOut) {
      throw incomplete(`was killed after exceeding its ${timeoutMs}ms timeout`)
    }

    const outcome = signal
      ? `was killed by ${signal}`
      : `exited with code ${status}`

    if (stderr) {
      throw status !== 0 && isIncompleteStderr(stderr)
        ? incomplete(outcome)
        : stderr
    }

    // Without this check, a standby/wake that ended non-zero without saying
    // why looks identical to a successful one and gets optimistically reported
    // to Home Assistant. https://github.com/FunkeyFlo/ps5-mqtt/issues/675
    if (status !== 0) {
      throw incomplete(outcome)
    }

    debug(stdout)
  }

  // `runPlayactor` blocks the event loop, so power commands never overlap on
  // their own. Pausing between standby attempts is asynchronous though, and a
  // wake or second standby must not open a Remote Play session in that gap, so
  // power commands queue behind each other.
  let powerQueue: Promise<unknown> = Promise.resolve()
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = powerQueue.then(task, task)
    powerQueue = run.catch(() => undefined)
    return run
  }

  const lastWakeAt = new Map<string, number>()
  const describeWakeAge = (ip: string): string => {
    const at = lastWakeAt.get(ip)
    return at === undefined
      ? "no wake command from this add-on since it started"
      : `${Math.round((Date.now() - at) / 1000)}s after the last wake command from this add-on`
  }

  const standbyWithRetry = async (ip: string): Promise<void> => {
    const maxAttempts = standbyRetryDelaysMs.length + 1
    for (let attempt = 1; ; attempt++) {
      const startedAt = Date.now()
      reapOrphanedPowerCommands(ip)
      try {
        await runPowerCommand(
          buildStandbyCommand(ip),
          STANDBY_TIMEOUT_MS,
          (outcome) => new PlayactorKilledError(outcome),
        )
        if (attempt > 1) {
          debug(`standby for ${ip} succeeded on attempt ${attempt}`)
        }
        return
      } catch (error) {
        const retryDelay = standbyRetryDelaysMs[attempt - 1]
        const retryReason = isControlSessionRejection(error)
          ? "The console rejected the control session"
          : failureMatches(error, REMOTE_IN_USE)
            ? "The console still holds a Remote Play session"
            : error instanceof PlayactorKilledError
              ? "playactor did not complete"
              : undefined
        const willRetry = retryReason !== undefined && retryDelay !== undefined
        debug(
          `standby for ${ip} failed (attempt ${attempt}/${maxAttempts}, ` +
            `${Date.now() - startedAt}ms, ${describeWakeAge(ip)}): ` +
            summarizeFailure(error) +
            (willRetry ? `. ${retryReason}; retrying in ${retryDelay}ms` : ""),
        )
        if (!willRetry) {
          throw error
        }
        await delayMillis(retryDelay)
      }
    }
  }

  return {
    wake(ip: string): Promise<void> {
      return serialized(async () => {
        lastWakeAt.set(ip, Date.now())
        reapOrphanedPowerCommands(ip)
        await runPowerCommand(
          buildWakeCommand(ip),
          WAKE_TIMEOUT_MS,
          (outcome) => new WakeUnconfirmedError(outcome),
          (stderr) => stderr.includes(WAKE_NOT_CONFIRMED_STDERR),
        )
      })
    },

    standby(ip: string): Promise<void> {
      return serialized(() => standbyWithRetry(ip))
    },

    async check(ip: string): Promise<Device> {
      const { code, stdout, stderr } = sh.exec(buildCheckCommand(ip), {
        silent: true,
        timeout: CHECK_SHELLJS_TIMEOUT_MS,
        env: PLAYACTOR_ENV,
      })

      if (code > 1 && stderr) {
        throw new Error(stderr)
      }

      if (!stdout) {
        throw (
          "No data received from Playstation. If this error continues, " +
          "your Playstation is likely powered off or unreachable - it will " +
          "not be available until it is in either rest mode/powered on and reachable."
        )
      }

      return JSON.parse(stdout) as Device
    },
  }
}
