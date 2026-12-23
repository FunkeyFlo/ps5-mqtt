# Configuration

## Example Configuration

```yaml
mqtt: {}                            # [optional] MQTT connection info

logger: @ha:ps5:*                   # Will capture all events logged by PS5-MQTT

device_check_interval: 5000         # Recommended interval for checking device state

device_discovery_interval: 60000    # Recommended interval for discovering 'new' devices

include_ps4_devices: false          # Only enable if you only require awake/standby functionality

psn_accounts:                       # [optional] Add PSN accounts to match online activity to your devices
  - username: MyPsnUser
    npsso: '!secret my_npsso'       # NPSSO token (expires after two months 😢)
    preferred_ps5: 70C881D600B0     # ID of the PS5 that will be preferred when activity can be matched to multiple PS5's
    preferred_ps4: 60E899D600B0     # ID of the PS4 that will be preferred when activity can be matched to multiple PS4's

account_check_interval: 5000        # Recommended interval for checking account state (don't go lower than 3000!)
account_idle_check_interval: 60000  # Interval for checking account state while none of your consoles is awake
```

### `mqtt` _optional_

Optional [MQTT][mqtt-broker] connection information.

If no information was provided the connection information will be acquired automatically.

**If you don't use the default Home Assistant discovery topic (i.e., "homeassistant"), you MUST set the `discovery_topic` to your custom discovery topic as this cannot be acquired automatically.**

```yaml
host: 192.168.0.2 # (ip)address of your mqtt broker
port: "1883" # port of your mqtt broker
user: mqttuser # username used for connecting to your mqtt broker
pass: somepassword # password used for connecting to your mqtt broker
discovery_topic: custom_topic # Home Assistant discovery topic. Must be set if you've changed the discovery topic in Home Assistant. Default: homeassistant
```

### `logger`

For logging the [debug][node-debug] npm module is used. This allows you to filter your log by certain topics.

### `device_check_interval`

Value in miliseconds that lets you change the frequency of scanning for PS5 state changes.

### `device_discovery_interval`

Value in miliseconds that lets you change the frequency of discovering PS5 devices.

### `account_check_interval`

Value in miliseconds that lets you change the frequency of checking the online status of a PSN account.

_Be carefult! the PSN API's have a rate limit of 300 requests per 15 minutes. So don't go lower than 3000ms!_

This interval is used while at least one of your consoles is awake. While none are awake, `account_idle_check_interval` is used instead.

### `account_idle_check_interval`

Value in miliseconds that lets you change the frequency of checking the online status of a PSN account while none of your consoles is awake (default: `60000`).

Account presence is retrieved from PSN's servers, not from your console, so it keeps updating when your console is in rest mode or switched off.

_The rate limit described under `account_check_interval` applies here too, per account._

### `include_ps4_devices` _optional_

If enabled (`true`) the add-on will also discover / allow the registration of Playstation 4 devices.

_NOTE: Playstation 4 devices **only support Standby/Awake as controls**! They also get the title ID sensor, which shows an ID when PSN activity matches the device. If you want more functionality use the [HA integration for PS4][ha-ps4] instead!_

### `psn_account(s)` _optional_, _multiple_

The registered PSN accounts will be used by the application to track online activity and used to make a _best-effort_ match on your device(s).

_NOTE: Without this information, you will not see "playing" status or what game you are playing!_

Follow [these steps][psn-api-auth] to get an NPSSO token. You can copy the below into the config editor in Home Assistant for correct formatting. You can get your PS5 ID from the PS5-MQTT Web UI page.

```yaml
- username: MyPsnUser # only a label, the API will retrieve the actual accountname with the npsso
  npsso: "!secret my_npsso" # token used for authenticating with PSN API's
  preferred_ps5: 70C881D600B0 # ID of the PS5 that will be preferred when activity can be matched to multiple PS5's
  preferred_ps4: 60E899D600B0 # ID of the PS4 that will be preferred when activity can be matched to multiple PS4's
```

_NOTE 1: The add-on does a best effort match to map PSN account activity to a device. This means that if you have multiple devices **and** you use the same account to game on both devices at the same time the add-on will match the activity to only one device._

_NOTE 2: The NPSSO token itself expires after two months, but the add-on only needs it to bootstrap an account. Once authenticated, the underlying PSN access/refresh tokens are persisted to disk (see [`PSN_AUTH_STORE_DIR`](#psn_auth_store_dir-optional) below) and automatically refreshed on every restart, so in practice you should only need to provide a fresh NPSSO the first time, or after the add-on has been powered off for more than ~60 days (long enough for the persisted refresh token to expire). If both the persisted tokens and the configured NPSSO have expired, the add-on logs a clear message asking you to generate a new NPSSO instead of crashing — device discovery and control keep working regardless._

_NOTE 3: You don't have to use a `!secret` for the `npsso` token. But it is highly advised as it's basically a password._

### Account presence entities

For every PSN account in `psn_accounts` the add-on creates a Home Assistant device named `PSN <account>` with three entities (e.g. for `MyPsnUser`):

| Entity                               | Meaning                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `binary_sensor.psn_mypsnuser_online` | Whether PSN reports the account as online.                                                      |
| `sensor.psn_mypsnuser_last_online`   | Timestamp PSN reports for when the account was last online. Unknown when PSN doesn't supply it. |
| `sensor.psn_mypsnuser_platform`      | Platform the account is currently online on (e.g. `PS5`). Unknown while the account is offline. |

These come from PSN's servers, not from your console, so they are independent of console availability and power state and are polled even when no console is awake (see `account_check_interval` and `account_idle_check_interval`).

- A failed PSN request (network, PSN outage, expired tokens) makes the entities **unavailable**; it never turns the account "off". The last known values return once a poll succeeds again.
- The values are exactly what PSN reports. If the account has set itself to "Appear Offline", or isn't signed in to PSN anywhere (a console in rest mode may not keep its user signed in), PSN reports it as offline.

### Console entities

Every discovered console is a Home Assistant device with these entities (e.g. for a console with ID `70C881D600B0`):

| Entity                      | Meaning                                                                                                                                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `switch.<console>_power`    | Wakes the console or puts it in standby.                                                                                                                                                |
| `sensor.<console>_activity` | `playing`, `idle` or `none` (console in standby).                                                                                                                                       |
| `sensor.<console>_title_id` | PSN title ID of the game being played (e.g. `CUSA00000`). Unknown while the console is idle or in rest mode, unavailable while it is offline. Needs a PSN account (see `psn_accounts`). |

The title ID is also published as `title_id` in the console's state message on the `ps5-mqtt/<console id>` topic.

### `PSN_AUTH_STORE_DIR` _optional_, _advanced_, _environment variable only_

Directory where the persisted PSN OAuth tokens (`psn-auth.json`) are stored between restarts. Not exposed as a `psn_accounts`/add-on config option; set it as an environment variable if you need to override the default.

- On the Home Assistant add-on, this defaults to `/data`, which is private, add-on-specific storage that already survives add-on restarts and updates — no configuration needed.
- Outside of the add-on (plain Docker/standalone), it falls back to `~/.config/ps5-mqtt` if unset. That directory typically lives inside the container's writable layer, so it **will not** survive the container being recreated (e.g. `docker compose up --force-recreate`, image updates). For durable persistence in that setup, point `PSN_AUTH_STORE_DIR` at a volume you already mount, e.g. the same one used for `CREDENTIAL_STORAGE_PATH`:

  ```yaml
  environment:
    - CREDENTIAL_STORAGE_PATH=/config/credentials.json
    - PSN_AUTH_STORE_DIR=/config
  ```

The file is written with `0600` permissions (owner read/write only) and only ever contains token material, never logged in plaintext.

### `device_discovery_broadcast_address` _optional_

IP address the addon will use for UDP broadcasting which is required for device discovery.

By default the addon broadcasts on the global broadcast address as well as the subnet-directed broadcast address of every locally attached network interface, so devices are found even on a non-default-route subnet (e.g. a multihomed host bridged onto both a primary LAN and a secondary VLAN).

Set this option only to override that default and broadcast to a single, explicit address instead.

<!-- LINKS -->

[npsso]: https://ca.account.sony.com/api/v1/ssocookie
[ha-ps4]: https://www.home-assistant.io/integrations/ps4/
[node-debug]: https://github.com/debug-js/debug
[mqtt-broker]: https://www.home-assistant.io/integrations/mqtt/
[psn-api-auth]: https://psn-api.achievements.app/authentication/authenticating-manually#get-started
