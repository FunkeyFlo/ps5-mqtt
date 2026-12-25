import createDebugger from "debug"
import { call, getContext, put, select } from "redux-saga/effects"
import type { DeviceCheck, PlayactorClient } from "../../playactor/client"
import { PLAYACTOR_CLIENT } from "../../services"
import { createErrorLogger } from "../../util/error-logger"
import { updateDevice, updateHomeAssistant } from "../action-creators"
import { getDeviceList, getDeviceRegistry } from "../selectors"
import type { Device } from "../types"

const debug = createDebugger("@ha:ps5:checkDevicesState")
const errorLogger = createErrorLogger()

// A check re-pings every 5 seconds inside its 15-second check window, so
// individual dropped packets are absorbed. However, brief Wi-Fi roams or
// SoC/NIC transitions during power-state changes can cause the console to be
// silent across a check window. Require two consecutive failed poll cycles
// before marking a previously available console offline in Home Assistant.
const MAX_TRANSIENT_CHECK_FAILURES = 1

function* checkDevicesState() {
  const playactor: PlayactorClient = yield getContext(PLAYACTOR_CLIENT)

  const devices: Device[] = yield select(getDeviceList)
  for (const { id, address } of devices) {
    // The server keeps running during a check, so a rediscovery can move the
    // console to a new address meanwhile. Read the device again after the
    // check, or the update below would put the old address back.
    let device: Device
    try {
      const checked: DeviceCheck = yield call(
        [playactor, playactor.check],
        address.address,
      )
      device = (yield select(getDeviceRegistry))[id]

      if (device.transitioning) {
        debug("Device is transitioning", device.transitioning, checked.status)
        if ((device.checkFailures ?? 0) > 0) {
          yield put(updateDevice({ id: device.id, checkFailures: 0 }))
        }
        continue
      }

      // only send updates if ps5 is truly changing states or when ps5 has become available
      if (device.status !== checked.status || !device.available) {
        debug("Update HA")
        yield put(
          updateHomeAssistant({
            ...device,
            status: checked.status,
            activity: undefined, // set by the PSN presence check
            available: true,
            checkFailures: 0,
          }),
        )
      } else if ((device.checkFailures ?? 0) > 0) {
        yield put(updateDevice({ id: device.id, checkFailures: 0 }))
      }
    } catch (e) {
      errorLogger(e)
      device = (yield select(getDeviceRegistry))[id]

      if (device.transitioning) {
        debug("Device is transitioning; ignoring check failure")
        continue
      }

      const failures = (device.checkFailures ?? 0) + 1
      if (device.available && failures <= MAX_TRANSIENT_CHECK_FAILURES) {
        debug(
          `Transient check failure (${failures}/${MAX_TRANSIENT_CHECK_FAILURES}) for ${device.id}`,
        )
        yield put(updateDevice({ id: device.id, checkFailures: failures }))
        continue
      }

      // previously available ps5 cannot be located
      if (device.available || device.status !== "UNKNOWN") {
        yield put(
          updateHomeAssistant({
            ...device,
            status: "UNKNOWN",
            available: false,
            activity: undefined,
            checkFailures: failures,
          }),
        )
      }
    }
  }
}

export { checkDevicesState }
