import { configureStore } from "@reduxjs/toolkit"
import createSagaMiddleware from "redux-saga"

import type { DeviceCheck, PlayactorClient } from "../../playactor/client"
import { MQTT_CLIENT, PLAYACTOR_CLIENT, SETTINGS } from "../../services"
import { addDevice, pollDevices } from "../action-creators"
import reducer from "../reducer"
import saga from "../saga"
import type { Device } from "../types"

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

  const start = (check: PlayactorClient["check"]) => {
    const client = {
      check: jest.fn(check),
      wake: jest.fn().mockResolvedValue(undefined),
      standby: jest.fn().mockResolvedValue(undefined),
    }
    const sagaMiddleware = createSagaMiddleware({
      context: {
        [PLAYACTOR_CLIENT]: client,
        [MQTT_CLIENT]: { publish: jest.fn().mockResolvedValue(undefined) },
        [SETTINGS]: { checkDevicesInterval: POLL_INTERVAL_MS },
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
})
