import lodash from "lodash"
import { call, delay, getContext, put } from "redux-saga/effects"
import {
  WakeUnconfirmedError,
  type PlayactorClient,
} from "../../playactor/client"
import { PLAYACTOR_CLIENT } from "../../services"
import { createErrorLogger } from "../../util/error-logger"
import { setTransitioning, updateHomeAssistant } from "../action-creators"
import type { ChangePowerModeAction, Device } from "../types"

const debugError = createErrorLogger()

const WAKE_CONFIRM_ATTEMPTS = 3
const WAKE_CONFIRM_DELAY_MS = 5000

function* confirmAwake(playactor: PlayactorClient, device: Device) {
  for (let attempt = 0; attempt < WAKE_CONFIRM_ATTEMPTS; attempt++) {
    yield delay(WAKE_CONFIRM_DELAY_MS)
    try {
      const checked: Device = yield call(
        [playactor, playactor.check],
        device.address.address,
      )
      if (checked.status === "AWAKE") {
        // Not transitioning, for the reason given in `turnOnDevice`.
        yield put(
          updateHomeAssistant({
            ...device,
            status: "AWAKE",
            transitioning: false,
          }),
        )
        return
      }
    } catch (e) {
      debugError(e)
    }
  }
}

function* turnOnDevice(action: ChangePowerModeAction) {
  if (action.payload.mode !== "AWAKE") {
    return
  }

  const playactor: PlayactorClient = yield getContext(PLAYACTOR_CLIENT)

  yield put(
    setTransitioning(
      lodash.merge({}, action.payload.device, { transitioning: true }),
    ),
  )
  try {
    yield call(
      [playactor, playactor.wake],
      action.payload.device.address.address,
    )

    // `device` is as it was when the command arrived, possibly mid-transition.
    // The 15 s timer may already have run, so writing `true` back would leave
    // nothing to clear it and no further status would be published.
    yield put(
      updateHomeAssistant({
        ...action.payload.device,
        status: "AWAKE",
        transitioning: false,
      }),
    )
  } catch (e) {
    debugError(e)
    if (e instanceof WakeUnconfirmedError) {
      yield* confirmAwake(playactor, action.payload.device)
    }
  }
}

export { turnOnDevice }
