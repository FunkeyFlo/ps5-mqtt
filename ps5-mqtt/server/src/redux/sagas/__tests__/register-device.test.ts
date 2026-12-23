import { expectSaga } from "redux-saga-test-plan"
import * as matchers from "redux-saga-test-plan/matchers"

import { MQTT_CLIENT, Settings, SETTINGS } from "../../../services"
import { registerDevice } from "../../action-creators"
import type { Device } from "../../types"
import { registerDevice as registerDeviceSaga } from "../register-device"

const settings = { discoveryTopic: "homeassistant" } as Settings

const device: Device = {
  address: { address: "192.168.0.10", port: 80 },
  available: true,
  id: "70C881D600B0",
  name: "Living Room PS5",
  normalizedName: "living_room_ps5",
  status: "AWAKE",
  systemVersion: "09.60.00",
  transitioning: false,
  type: "PS5",
  activity: undefined,
}

const expectedDevice = {
  manufacturer: "Sony",
  model: "Playstation 5",
  name: "Living Room PS5",
  identifiers: ["70C881D600B0"],
  connections: [["ip", "192.168.0.10"]],
  sw_version: "09.60.00",
}

const availability = [
  {
    topic: "ps5-mqtt/70C881D600B0",
    value_template: "{{ value_json.device_status }}",
  },
]

const register = async () => {
  const publish = jest.fn().mockResolvedValue({})
  await expectSaga(registerDeviceSaga, registerDevice(device))
    .provide([
      [matchers.getContext(MQTT_CLIENT), { publish }],
      [matchers.getContext(SETTINGS), settings],
    ])
    .run()

  return Object.fromEntries(
    publish.mock.calls.map(([topic, message, opts]) => [
      topic,
      { config: JSON.parse(message), opts },
    ]),
  )
}

describe("Register device saga", () => {
  // Source: the task asks for a title id sensor beside the existing entities.
  test("announces a title id sensor sharing the console's state topic", async () => {
    const topics = await register()

    const titleId = topics["homeassistant/sensor/70C881D600B0/title_id/config"]
    expect(titleId.config).toEqual({
      availability,
      unique_id: "70C881D600B0_title_id_ps5mqtt",
      state_topic: "ps5-mqtt/70C881D600B0",
      name: "title id",
      device: expectedDevice,
      enabled_by_default: true,
      value_template: "{{ value_json.title_id | default('unknown', true) }}",
    })
    expect(titleId.opts).toEqual({ qos: 1, retain: true })
  })

  // Source: the task keeps every existing topic, key and unique id unchanged.
  test("keeps the power switch config unchanged", async () => {
    const topics = await register()

    expect(topics["homeassistant/switch/70C881D600B0/power/config"]).toEqual({
      config: {
        availability,
        name: "power",
        command_topic: "ps5-mqtt/70C881D600B0/set/power",
        state_topic: "ps5-mqtt/70C881D600B0",
        unique_id: "70C881D600B0_power_ps5mqtt",
        state_on: "AWAKE",
        state_off: "STANDBY",
        payload_on: "AWAKE",
        payload_off: "STANDBY",
        optimistic: false,
        value_template: "{{ value_json.power }}",
        icon: "mdi:sony-playstation",
        device: expectedDevice,
      },
      opts: { qos: 1, retain: true },
    })
  })

  test("keeps the activity sensor config unchanged", async () => {
    const topics = await register()

    expect(topics["homeassistant/sensor/70C881D600B0/activity/config"]).toEqual(
      {
        config: {
          availability,
          unique_id: "70C881D600B0_activity_ps5mqtt",
          state_topic: "ps5-mqtt/70C881D600B0",
          name: "activity",
          device: expectedDevice,
          enabled_by_default: true,
          json_attributes_topic: "ps5-mqtt/70C881D600B0",
          value_template: "{{ value_json.activity }}",
        },
        opts: { qos: 1, retain: true },
      },
    )
  })

  // Source: review finding - an existing console must still register when
  // the new discovery publish is rejected.
  test("still registers the console when the title id publish is rejected", async () => {
    const publish = jest
      .fn()
      .mockImplementation(async (topic: string) =>
        topic.endsWith("/title_id/config")
          ? Promise.reject(new Error("broker refused"))
          : {},
      )

    const { effects } = await expectSaga(
      registerDeviceSaga,
      registerDevice(device),
    )
      .provide([
        [matchers.getContext(MQTT_CLIENT), { publish }],
        [matchers.getContext(SETTINGS), settings],
      ])
      .run()

    expect(
      (effects.put ?? []).map(
        (e) => (e.payload.action as { type: string }).type,
      ),
    ).toEqual(["ADD_DEVICE", "UPDATE_HOME_ASSISTANT"])
  })
})
