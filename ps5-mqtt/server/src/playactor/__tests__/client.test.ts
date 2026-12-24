import { spawnSync } from "child_process"
import lodash from "lodash"
import sh from "shelljs"

import type { Device } from "../../redux/types"
import {
  createPlayactorClient,
  isControlSessionRejection,
  PlayactorKilledError,
  summarizeFailure,
  WakeUnconfirmedError,
} from "../client"
import { type PlayactorRun, runPlayactor } from "../run-playactor"

jest.mock("shelljs")
jest.mock("../run-playactor")
jest.mock("child_process", () => ({
  spawnSync: jest.fn(() => ({ status: 1 })),
}))

const mockSpawnSync = jest.mocked(spawnSync)

const mockExec = jest.mocked(sh.exec)
const mockRun = jest.mocked(runPlayactor)

type ExecReturn = ReturnType<typeof sh.exec>

const CREDENTIAL_PATH = "/tmp/creds.json"
const IP = "192.168.0.10"

const WAKE_CMD =
  `playactor wake --ip ${IP}` +
  ` --timeout 5000 --connect-timeout 5000 --no-open-urls --no-auth` +
  ` -c ${CREDENTIAL_PATH}`

const STANDBY_CMD =
  `playactor standby --ip ${IP}` +
  ` --timeout 10000 --connect-timeout 10000 --no-open-urls --no-auth` +
  ` -c ${CREDENTIAL_PATH}`

const CHECK_CMD =
  `playactor check --ip ${IP} --machine-friendly` +
  ` --timeout 15000 --connect-timeout 10000 --no-open-urls --no-auth` +
  ` -c ${CREDENTIAL_PATH}`

// Every playactor invocation must carry the preload shim in NODE_OPTIONS
// (see ../preload.ts); the exact path differs between ts-jest (src/) and the
// built bundle (dist/), so only the file name is pinned here.
const playactorEnv = expect.objectContaining({
  NODE_OPTIONS: expect.stringContaining("playactor-preload.js"),
})
const execOptions = (timeout: number) => ({
  silent: true,
  timeout,
  env: playactorEnv,
})

// What runPlayactor returns when its timeout killed playactor (spawnSync's
// own reading: ETIMEDOUT, the kill signal, no exit code).
const TIMED_OUT = { status: null, signal: "SIGKILL", timedOut: true } as const

describe("PlayactorClient", () => {
  beforeEach(() => {
    jest.clearAllMocks()
    // clearAllMocks keeps queued mockReturnValueOnce values, so a test that
    // fails before using its queue would hand them to the next test.
    mockRun.mockReset()
    mockExec.mockReset()
  })

  const client = createPlayactorClient({
    credentialStoragePath: CREDENTIAL_PATH,
  })

  describe("wake", () => {
    test("builds the correct command and resolves on success", async () => {
      mockRun.mockReturnValue(runResult({ status: 0, stdout: "ok" }))

      await expect(client.wake(IP)).resolves.toBeUndefined()
      expect(mockRun).toHaveBeenCalledWith(WAKE_CMD, 10000, playactorEnv)
    })

    test("includes the --pass-code fragment when a passcode is configured", async () => {
      mockRun.mockReturnValue(runResult({ status: 0, stdout: "ok" }))
      const clientWithPasscode = createPlayactorClient({
        credentialStoragePath: CREDENTIAL_PATH,
        loginPasscode: "1234",
      })

      await clientWithPasscode.wake(IP)

      expect(mockRun).toHaveBeenCalledWith(
        `playactor wake --ip ${IP}` +
          ` --timeout 5000 --connect-timeout 5000 --no-open-urls --no-auth` +
          ` --pass-code '1234'` +
          ` -c ${CREDENTIAL_PATH}`,
        10000,
        playactorEnv,
      )
    })

    test("throws the raw stderr when playactor writes to stderr", async () => {
      mockRun.mockReturnValue(runResult({ status: 0, stderr: "boom" }))

      await expect(client.wake(IP)).rejects.toBe("boom")
    })

    test("passes --ps5 when PS4 devices are excluded", async () => {
      mockRun.mockReturnValue(runResult({ status: 0, stdout: "ok" }))
      const ps5OnlyClient = createPlayactorClient({
        credentialStoragePath: CREDENTIAL_PATH,
        allowPs4Devices: false,
      })

      await ps5OnlyClient.wake(IP)

      expect(mockRun).toHaveBeenCalledWith(
        `playactor wake --ip ${IP}` +
          ` --timeout 5000 --connect-timeout 5000 --no-open-urls --no-auth` +
          ` --ps5 -c ${CREDENTIAL_PATH}`,
        10000,
        playactorEnv,
      )
    })

    // https://github.com/FunkeyFlo/ps5-mqtt/issues/675
    // Ended by a signal it did not send itself, such as the kernel's OOM
    // killer: no exit code and nothing on stderr.
    test("rejects when playactor is killed without completing", async () => {
      mockRun.mockReturnValue(runResult({ status: null, signal: "SIGKILL" }))

      await expect(client.wake(IP)).rejects.toThrow(/was killed by SIGKILL/)
    })

    // https://github.com/FunkeyFlo/ps5-mqtt/issues/701
    // playactor sends WAKEUP before it waits for AWAKE, so a run the timeout
    // killed is "not confirmed in time", not "never woken".
    test("flags a timeout-kill as an unconfirmed wake rather than a failed one", async () => {
      mockRun.mockReturnValue(runResult(TIMED_OUT))

      await expect(client.wake(IP)).rejects.toBeInstanceOf(WakeUnconfirmedError)
    })

    // The kill timeout outlasts playactor's own, so a console that is slow to
    // come up usually ends with playactor's own message, not a kill.
    test("flags playactor's own wait timeout as an unconfirmed wake", async () => {
      mockRun.mockReturnValue(
        runResult({
          status: 1,
          stdout: "",
          stderr:
            "Error: Device didn't wake in time\n    at Waker.deviceAwakened",
        }),
      )

      await expect(client.wake(IP)).rejects.toBeInstanceOf(WakeUnconfirmedError)
    })

    // No WAKEUP was sent when the console could not be found, so this stays
    // a plain failure (message as printed by playactor 0.4.1).
    test("throws the raw stderr for any other non-zero exit with stderr", async () => {
      const stderr = `Error: Unable to locate device: device at ${IP}`
      mockRun.mockReturnValue(runResult({ status: 1, stdout: "", stderr }))

      await expect(client.wake(IP)).rejects.toBe(stderr)
    })
  })

  describe("standby", () => {
    test("builds the correct command and resolves on success", async () => {
      mockRun.mockReturnValue(runResult({ status: 0, stdout: "ok" }))

      await expect(client.standby(IP)).resolves.toBeUndefined()
      expect(mockRun).toHaveBeenCalledWith(STANDBY_CMD, 25000, playactorEnv)
    })

    test("throws the raw stderr when playactor writes to stderr", async () => {
      mockRun.mockReturnValue(runResult({ status: 0, stderr: "nope" }))

      await expect(client.standby(IP)).rejects.toBe("nope")
    })

    test("passes --ps5 when PS4 devices are excluded", async () => {
      mockRun.mockReturnValue(runResult({ status: 0, stdout: "ok" }))
      const ps5OnlyClient = createPlayactorClient({
        credentialStoragePath: CREDENTIAL_PATH,
        allowPs4Devices: false,
      })

      await ps5OnlyClient.standby(IP)

      expect(mockRun).toHaveBeenCalledWith(
        `playactor standby --ip ${IP}` +
          ` --timeout 10000 --connect-timeout 10000 --no-open-urls --no-auth` +
          ` --ps5 -c ${CREDENTIAL_PATH}`,
        25000,
        playactorEnv,
      )
    })

    // https://github.com/FunkeyFlo/ps5-mqtt/issues/675
    // Standby's full handshake (discovery, session init, login, passcode,
    // then the standby request) can outlast the timeout. A run it killed
    // must reject, or the saga reports STANDBY although the console never
    // went to standby.
    test("rejects when the timeout killed playactor", async () => {
      mockRun.mockReturnValue(runResult(TIMED_OUT))
      const fastClient = createPlayactorClient({
        credentialStoragePath: CREDENTIAL_PATH,
        standbyRetryDelaysMs: [],
      })

      await expect(fastClient.standby(IP)).rejects.toBeInstanceOf(
        PlayactorKilledError,
      )
    })
  })

  // https://github.com/FunkeyFlo/ps5-mqtt/issues/717
  // A playactor standby left running keeps the console's only Remote Play
  // control session, and every later attempt is rejected with 403.
  describe("orphaned playactor power commands", () => {
    const callOrder: string[] = []

    beforeEach(() => {
      callOrder.length = 0
      mockSpawnSync.mockImplementation(((cmd: string) => {
        callOrder.push(`reap:${cmd}`)
        return { status: 0 }
      }) as unknown as typeof spawnSync)
      mockRun.mockImplementation((cmd: string) => {
        callOrder.push(`run:${cmd.split(" ")[1]}`)
        return runResult(TIMED_OUT)
      })
    })

    test("kills leftover standby/wake processes before every standby attempt", async () => {
      const retryClient = createPlayactorClient({
        credentialStoragePath: CREDENTIAL_PATH,
        standbyRetryDelaysMs: [0],
      })

      await expect(retryClient.standby(IP)).rejects.toBeInstanceOf(
        PlayactorKilledError,
      )

      expect(callOrder).toEqual([
        "reap:pkill",
        "run:standby",
        "reap:pkill",
        "run:standby",
      ])
      expect(mockSpawnSync).toHaveBeenCalledWith(
        "pkill",
        ["-f", `[p]layactor (standby|wake) --ip ${IP}( |$)`],
        expect.anything(),
      )
    })

    test("kills leftover processes before a wake", async () => {
      await expect(client.wake(IP)).rejects.toBeInstanceOf(WakeUnconfirmedError)

      expect(callOrder).toEqual(["reap:pkill", "run:wake"])
    })

    test("does not pass an address that is not an IP to pkill", async () => {
      await expect(client.wake("1.2.3.4; rm -rf /")).rejects.toBeDefined()

      expect(mockSpawnSync).not.toHaveBeenCalled()
    })
  })

  // https://github.com/FunkeyFlo/ps5-mqtt/issues/701
  // A faithful fake of the reported console: `/sess/init` answers, then
  // `/sess/ctrl` is rejected with 403 / 80108bff on the first attempt (which
  // playactor prints as "Registration error: 403: Forbidden: Other Error") and
  // accepted on the next. The same stderr the user saw is replayed here.
  describe("standby when the console rejects the control session", () => {
    const CTRL_REJECTED = runResult({
      status: 1,
      stderr: "Registration error: 403: Forbidden: Other Error\n",
    })
    const retryingClient = createPlayactorClient({
      credentialStoragePath: CREDENTIAL_PATH,
      standbyRetryDelaysMs: [1, 1],
    })

    test("repeats the whole standby command and succeeds on the retry", async () => {
      mockRun
        .mockReturnValueOnce(CTRL_REJECTED)
        .mockReturnValueOnce(runResult({ status: 0 }))

      await expect(retryingClient.standby(IP)).resolves.toBeUndefined()

      // Same full command each time: playactor re-discovers and opens a
      // fresh session (fresh nonce) per run.
      expect(mockRun).toHaveBeenCalledTimes(2)
      expect(mockRun).toHaveBeenNthCalledWith(
        1,
        STANDBY_CMD,
        25000,
        playactorEnv,
      )
      expect(mockRun).toHaveBeenNthCalledWith(
        2,
        STANDBY_CMD,
        25000,
        playactorEnv,
      )
    })

    test("gives up after the bounded number of attempts and surfaces the last error", async () => {
      mockRun.mockReturnValue(CTRL_REJECTED)

      await expect(retryingClient.standby(IP)).rejects.toBe(
        "Registration error: 403: Forbidden: Other Error\n",
      )
      expect(mockRun).toHaveBeenCalledTimes(3)
    })

    test.each([
      [
        "a different 403 reason",
        "Registration error: 403: Forbidden: Registration failed, probably invalid PIN",
      ],
      ["a missing passcode", "PASSCODE_IS_NEEDED"],
      ["an unreachable console", "Error: Could not find device"],
    ])("does not retry %s", async (_name, stderr) => {
      mockRun.mockReturnValue(runResult({ status: 1, stderr }))

      await expect(retryingClient.standby(IP)).rejects.toBe(stderr)
      expect(mockRun).toHaveBeenCalledTimes(1)
    })

    // https://github.com/FunkeyFlo/ps5-mqtt/issues/712
    // The first standby after a wake stalls until the timeout kills it;
    // sending the same command again succeeds.
    test("repeats the whole standby command after a timeout-kill", async () => {
      mockRun
        .mockReturnValueOnce(runResult(TIMED_OUT))
        .mockReturnValueOnce(runResult({ status: 0 }))

      await expect(retryingClient.standby(IP)).resolves.toBeUndefined()

      expect(mockRun).toHaveBeenCalledTimes(2)
      expect(mockRun).toHaveBeenNthCalledWith(
        2,
        STANDBY_CMD,
        25000,
        playactorEnv,
      )
    })

    // https://github.com/FunkeyFlo/ps5-mqtt/issues/717
    // With the add-on's `logger` option set to include playactor, playactor
    // writes its debug output to stderr while it works (this line is from
    // `DEBUG=playactor:* playactor standby`). A run the timeout killed after
    // that is still a kill, not a playactor error, so it is retried.
    test("repeats a timeout-kill even when playactor wrote to stderr first", async () => {
      mockRun
        .mockReturnValueOnce(
          runResult({
            ...TIMED_OUT,
            stderr:
              "2026-12-24T12:27:26.197Z playactor:cli:options findDevice " +
              "with: DeviceOptions {\n",
          }),
        )
        .mockReturnValueOnce(runResult({ status: 0 }))

      await expect(retryingClient.standby(IP)).resolves.toBeUndefined()
      expect(mockRun).toHaveBeenCalledTimes(2)
    })

    // https://github.com/FunkeyFlo/ps5-mqtt/issues/717
    // After a standby the timeout killed, the console can still answer the
    // next attempt with 80108b10, which playactor prints as below.
    test("repeats the standby while the console still says Remote Play is in use", async () => {
      mockRun
        .mockReturnValueOnce(runResult(TIMED_OUT))
        .mockReturnValueOnce(
          runResult({
            status: 1,
            stderr:
              "Registration error: 403: Forbidden: Remote is already in use\n",
          }),
        )
        .mockReturnValueOnce(runResult({ status: 0 }))

      await expect(retryingClient.standby(IP)).resolves.toBeUndefined()
      expect(mockRun).toHaveBeenCalledTimes(3)
    })

    test("gives up after repeated timeout-kills and surfaces the kill error", async () => {
      mockRun.mockReturnValue(runResult(TIMED_OUT))

      await expect(retryingClient.standby(IP)).rejects.toBeInstanceOf(
        PlayactorKilledError,
      )
      expect(mockRun).toHaveBeenCalledTimes(3)
    })

    test("retries a timeout-kill and a control session rejection in one run", async () => {
      mockRun
        .mockReturnValueOnce(runResult(TIMED_OUT))
        .mockReturnValueOnce(CTRL_REJECTED)
        .mockReturnValueOnce(runResult({ status: 0 }))

      await expect(retryingClient.standby(IP)).resolves.toBeUndefined()
      expect(mockRun).toHaveBeenCalledTimes(3)
    })

    test("a wake issued while standby is pausing between attempts waits its turn", async () => {
      mockRun
        .mockReturnValueOnce(CTRL_REJECTED)
        .mockReturnValue(runResult({ status: 0 }))

      const standby = retryingClient.standby(IP)
      const wake = retryingClient.wake(IP)
      await Promise.all([standby, wake])

      expect(
        mockRun.mock.calls.map(([command]) => command.split(" ")[1]),
      ).toEqual(["standby", "standby", "wake"])
    })

    test("a failed standby does not block the next power command", async () => {
      mockRun
        .mockReturnValueOnce(
          runResult({ status: 1, stderr: "PASSCODE_IS_NEEDED" }),
        )
        .mockReturnValue(runResult({ status: 0 }))

      await expect(retryingClient.standby(IP)).rejects.toBe(
        "PASSCODE_IS_NEEDED",
      )
      await expect(retryingClient.wake(IP)).resolves.toBeUndefined()
    })
  })

  describe("isControlSessionRejection", () => {
    test("matches only the generic 403 rejection", () => {
      expect(
        isControlSessionRejection(
          "Registration error: 403: Forbidden: Other Error",
        ),
      ).toBe(true)
      expect(
        isControlSessionRejection(
          new Error("Registration error: 403: Forbidden: Other Error"),
        ),
      ).toBe(true)
      expect(
        isControlSessionRejection("Registration error: 403: Forbidden"),
      ).toBe(false)
      expect(isControlSessionRejection(undefined)).toBe(false)
    })
  })

  describe("summarizeFailure", () => {
    test("keeps one line, masks key-shaped hex strings and bounds the length", () => {
      const key = "0123456789abcdef0123456789abcdef"
      expect(
        summarizeFailure(`failed for key ${key}\n    at stack frame`),
      ).toBe("failed for key <redacted>")
      expect(summarizeFailure("x".repeat(500))).toHaveLength(200)
      expect(summarizeFailure("")).toBe("no output")
    })
  })

  describe("check", () => {
    test("builds the correct command and returns the parsed device", async () => {
      mockExec.mockReturnValue(
        execResult({ code: 0, stdout: JSON.stringify(makeDevice()) }),
      )

      await expect(client.check(IP)).resolves.toEqual(makeDevice())
      expect(mockExec).toHaveBeenCalledWith(CHECK_CMD, execOptions(20000))
    })

    test("throws an Error when exit code > 1 and stderr is present", async () => {
      mockExec.mockReturnValue(execResult({ code: 2, stderr: "bad" }))

      await expect(client.check(IP)).rejects.toThrow("bad")
    })

    test("does not treat exit code > 1 without stderr as an error", async () => {
      mockExec.mockReturnValue(
        execResult({
          code: 2,
          stdout: JSON.stringify(makeDevice()),
          stderr: "",
        }),
      )

      await expect(client.check(IP)).resolves.toEqual(makeDevice())
    })

    test("throws the 'no data' message when stdout is empty", async () => {
      mockExec.mockReturnValue(execResult({ code: 0, stdout: "" }))

      await expect(client.check(IP)).rejects.toContain(
        "No data received from Playstation",
      )
    })

    test("propagates JSON parse errors for malformed stdout", async () => {
      mockExec.mockReturnValue(execResult({ code: 0, stdout: "not-json" }))

      await expect(client.check(IP)).rejects.toBeInstanceOf(SyntaxError)
    })
  })
})

// --- helpers ---

const DEFAULT_DEVICE: Device = {
  address: { address: IP, port: 80 },
  available: true,
  id: "mock-id-1",
  name: "mock-ps5-1",
  normalizedName: "mock_ps5_1",
  status: "AWAKE",
  systemVersion: "",
  transitioning: false,
  type: "PS5",
  activity: undefined,
}

function makeDevice(overrides: Partial<Device> = {}): Device {
  return lodash.merge({}, DEFAULT_DEVICE, overrides)
}

function runResult(over: Partial<PlayactorRun> = {}): PlayactorRun {
  return {
    status: 0,
    signal: null,
    stdout: "",
    stderr: "",
    timedOut: false,
    ...over,
  }
}

function execResult(
  over: Partial<{ code: number; stdout: string; stderr: string }> = {},
): ExecReturn {
  return { code: 0, stdout: "", stderr: "", ...over } as unknown as ExecReturn
}
