import { call, delay, getContext } from "redux-saga/effects"
import { Settings, SETTINGS } from "../../services"
import { createErrorLogger } from "../../util/error-logger"
import { checkDevicesState } from "./check-devices-state"

const debugError = createErrorLogger()

function* pollDevices() {
  const { checkDevicesInterval }: Settings = yield getContext(SETTINGS)

  while (true) {
    try {
      // Wait for the check: it takes 15 seconds to give up on a console that
      // does not answer, longer than the poll interval. This also lets
      // whatever stops the polling (a power command) stop the check, so an
      // older answer cannot overwrite the new state.
      yield call(checkDevicesState)
      yield delay(checkDevicesInterval)
    } catch (e) {
      debugError(e)
    }
  }
}

export { pollDevices }
