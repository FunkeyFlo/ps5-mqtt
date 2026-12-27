import { configureStore } from "@reduxjs/toolkit"
import createSagaMiddleware from "redux-saga"

import {
  WakeUnconfirmedError,
  type DeviceCheck,
  type PlayactorClient,
} from "../../playactor/client"
import { MQTT_CLIENT, PLAYACTOR_CLIENT, SETTINGS } from "../../services"
import { addDevice, pollDevices, setPowerMode } from "../action-creators"
import reducer from "../reducer"
import saga from "../saga"
import type { Device, Ps5Status } from "../types"

const POLL_INTERVAL_MS = 5000
const CHECK_TIMEOUT_MS = 15000

const DEVICE: Device = {
  address: { address: "192.0.2.10", port: 9302 },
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

// The checks run while the rest of the server does, so these run the real
// root saga and store against a check that takes time.
describe("device check polling", () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  const start = (
    check: PlayactorClient["check"],
    power: Partial<Pick<PlayactorClient, "wake" | "standby">> = {},
  ) => {
    const client = {
      check: jest.fn(check),
      wake: jest.fn(power.wake ?? (() => Promise.resolve())),
      standby: jest.fn(power.standby ?? (() => Promise.resolve())),
    }
    const publish = jest.fn().mockResolvedValue(undefined)
    const sagaMiddleware = createSagaMiddleware({
      context: {
        [PLAYACTOR_CLIENT]: client,
        [MQTT_CLIENT]: { publish },
        // The app's defaults. Without the account intervals the presence
        // poll, which starts after a transition, repeats every millisecond.
        [SETTINGS]: {
          checkDevicesInterval: POLL_INTERVAL_MS,
          checkAccountInterval: 5000,
          checkAccountIdleInterval: 60000,
        },
      },
    })
    const store = configureStore({
      reducer,
      middleware: (getDefault) =>
        getDefault({ serializableCheck: false }).concat(sagaMiddleware),
    })
    const task = sagaMiddleware.run(saga)
    store.dispatch(addDevice(DEVICE))
    store.dispatch(pollDevices())
    return {
      client,
      publish,
      store,
      device: () => store.getState().devices[DEVICE.id],
      stop: () => task.cancel(),
    }
  }

  const unreachable = () =>
    new Promise<DeviceCheck>((_, reject) =>
      setTimeout(() => reject(new Error("No answer")), CHECK_TIMEOUT_MS),
    )

  test("reports a console unavailable although polls come faster than a check gives up", async () => {
    const server = start(unreachable)

    await jest.advanceTimersByTimeAsync(
      2 * (CHECK_TIMEOUT_MS + POLL_INTERVAL_MS),
    )

    expect(server.device()).toMatchObject({
      available: false,
      status: "UNKNOWN",
    })
    server.stop()
  })

  test("starts the next check one poll interval after the last one ended", async () => {
    const startedAt: number[] = []
    const begin = Date.now()
    const server = start(() => {
      startedAt.push(Date.now() - begin)
      return unreachable()
    })

    await jest.advanceTimersByTimeAsync(
      2 * (CHECK_TIMEOUT_MS + POLL_INTERVAL_MS),
    )

    expect(startedAt).toEqual([0, 20000, 40000])
    server.stop()
  })

  test("drops an answer from before a power command", async () => {
    const server = start(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ status: "AWAKE" }), 100),
        ),
    )
    await jest.advanceTimersByTimeAsync(50)

    server.store.dispatch({
      type: "CHANGE_POWER_MODE",
      payload: { device: server.device(), mode: "STANDBY" },
    })
    await jest.advanceTimersByTimeAsync(1000)

    expect(server.client.standby).toHaveBeenCalledTimes(1)
    expect(server.device().status).toBe("STANDBY")
    server.stop()
  })

  test("keeps the new address when the console moved during a check", async () => {
    const server = start(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ status: "STANDBY" }), 100),
        ),
    )
    await jest.advanceTimersByTimeAsync(50)

    const moved = { address: "192.0.2.20", port: 9302 }
    server.store.dispatch(addDevice({ ...DEVICE, address: moved }))
    await jest.advanceTimersByTimeAsync(100)

    expect(server.device()).toMatchObject({ status: "STANDBY", address: moved })
    server.stop()
  })

  type Command = {
    mode: Ps5Status
    result: "succeeds" | "fails" | "unconfirmed"
    takesMs: number
  }

  // 1 s ends inside the 15 s transition window. 20 s ends after it, as a
  // standby that had to be retried does.
  const COMMANDS: Command[] = [1000, 20000].flatMap((takesMs) => [
    { mode: "STANDBY", result: "succeeds", takesMs },
    { mode: "STANDBY", result: "fails", takesMs },
    { mode: "AWAKE", result: "succeeds", takesMs },
    { mode: "AWAKE", result: "fails", takesMs },
    { mode: "AWAKE", result: "unconfirmed", takesMs },
  ])
  // The second command is sent inside, then outside, the first one's window.
  const GAPS_MS = [5000, 16000]

  const publishesAfter = async (commands: Command[], gapMs: number) => {
    let consoleStatus: Ps5Status = "STANDBY"
    const queued = [...commands]
    let queue: Promise<unknown> = Promise.resolve()
    // Power commands run one at a time, as the playactor client queues them.
    const run = () => {
      const { result, takesMs, mode } = queued.shift()
      const done = queue.then(async () => {
        await new Promise((resolve) => setTimeout(resolve, takesMs))
        if (result === "fails") {
          throw new Error("Socket closed before the connection was established")
        }
        consoleStatus = mode
        if (result === "unconfirmed") {
          throw new WakeUnconfirmedError("exited with code 1")
        }
      })
      queue = done.catch(() => undefined)
      return done
    }
    const server = start(async () => ({ status: consoleStatus }), {
      wake: run,
      standby: run,
    })

    for (const { mode } of commands) {
      server.store.dispatch(setPowerMode(server.device(), mode))
      await jest.advanceTimersByTimeAsync(gapMs)
    }
    await jest.advanceTimersByTimeAsync(90000)

    // The console is now changed by hand.
    consoleStatus = server.device().status === "AWAKE" ? "STANDBY" : "AWAKE"
    await jest.advanceTimersByTimeAsync(2 * POLL_INTERVAL_MS)

    const [, message] = server.publish.mock.lastCall ?? []
    server.stop()
    return message !== undefined && JSON.parse(message).power === consoleStatus
  }

  // https://github.com/FunkeyFlo/ps5-mqtt/issues/739
  // However power commands arrive and however long they take, the console's
  // status is published again once they have finished.
  test("keeps publishing the console's status after any one or two power commands", async () => {
    const sequences = [
      ...COMMANDS.map((first) => [first]),
      ...COMMANDS.flatMap((first) => COMMANDS.map((second) => [first, second])),
    ]

    const frozen: string[] = []
    for (const commands of sequences) {
      for (const gapMs of GAPS_MS) {
        jest.clearAllTimers()
        if (!(await publishesAfter(commands, gapMs))) {
          frozen.push(`${JSON.stringify(commands)} ${gapMs} ms apart`)
        }
      }
    }

    expect(frozen).toEqual([])
  }, 120000)
})
