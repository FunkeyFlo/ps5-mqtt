import { spawnSync } from "child_process"

export interface PlayactorRun {
  /** Exit code; null when a signal ended playactor. */
  status: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  /** The timeout ran out and killed playactor. */
  timedOut: boolean
}

/**
 * Run a `playactor ...` command line and wait for it, at most `timeoutMs`.
 *
 * The shell `exec`s the command, so the process the timeout kills is
 * playactor itself. shelljs's `exec` kills only its own helper process on a
 * timeout, and the playactor it started keeps running. `playactor standby`
 * waits for the console to close the Remote Play socket and has no deadline
 * of its own, so that leftover process kept the console's only control
 * session, and the console stayed awake and rejected every later session.
 * https://github.com/FunkeyFlo/ps5-mqtt/issues/717
 *
 * SIGKILL, because spawnSync blocks until the child has exited: a child that
 * outlived a catchable signal would block the whole add-on.
 */
export const runPlayactor = (
  command: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): PlayactorRun => {
  const result = spawnSync(`exec ${command}`, {
    shell: true,
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    env,
  })
  const timedOut =
    (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT"
  if (result.error && !timedOut) {
    throw result.error
  }
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut,
  }
}
