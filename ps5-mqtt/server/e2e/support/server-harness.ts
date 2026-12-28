import { ChildProcess, spawn } from "child_process"
import { once } from "events"
import fs from "fs"
import net from "net"
import os from "os"
import path from "path"
import { pathToFileURL } from "url"

import { createTestMqttClient, TestMqttClient } from "./mqtt-test-client"

// e2e/support -> e2e -> server -> ps5-mqtt -> repo root
const SERVER_DIR = path.resolve(__dirname, "..", "..")
const REPO_ROOT = path.resolve(SERVER_DIR, "..", "..")
const FAKE_PLAYACTOR_DIR = path.resolve(__dirname, "..", "fake-playactor")
const REAL_PLAYACTOR_DIR = path.resolve(__dirname, "..", "real-playactor")
const REDIRECT_PSN_URL = pathToFileURL(
  path.join(__dirname, "redirect-psn.mjs"),
).href

// Run the built server under Node's Yarn PnP runtime directly, instead of via
// `yarn node`. `yarn node` prepends Yarn's bin-shim directory (which includes
// the real `playactor` binary) to PATH, shadowing our fake; spawning node
// ourselves keeps our fake-playactor dir first on PATH.
const PNP_NODE_OPTIONS =
  `--require "${path.join(REPO_ROOT, ".pnp.cjs")}"` +
  ` --experimental-loader ${pathToFileURL(path.join(REPO_ROOT, ".pnp.loader.mjs")).href}`

export interface StartServerOptions {
  deviceId?: string
  deviceAddress?: string
  deviceStatus?: "STANDBY" | "AWAKE"
  /** How often check-devices-state polls. Defaults to effectively never. */
  deviceCheckInterval?: number
  /** Forwarded to playactor as `--pass-code` when set. */
  loginPasscode?: string
  /** Runs the real playactor instead of the fake, with these saved for it. */
  realPlayactorCredentials?: object
  /** The add-on's `logger` option; nothing is logged without it. */
  logger?: string
  /** What the options file holds; the server gets no options file without it. */
  optionsFile?: string
  /** The PSN_ACCOUNTS environment variable of the Docker setup. */
  psnAccounts?: string
  /** Where the stand-in console is; without it, discovery finds none. */
  discoveryAddress?: "127.0.0.1"
  /** Sends the server's PSN sign-in here instead of to PSN. */
  fakePsnUrl?: string
}

export interface ServerHandle {
  deviceId: string
  fixtureDir: string
  /** Where the server saves the credentials of the consoles it pairs. */
  credentialPath: string
  /** Where the web UI and its API are served. */
  webUrl: string
  mqtt: TestMqttClient
  /** What the server logged so far; complete once `stop` resolved. */
  log(): string
  /** Safe to call again once the server stopped. */
  stop(): Promise<void>
}

const randomSuffix = (): string => Math.random().toString(36).slice(2, 8)

const findFreePort = async (): Promise<number> => {
  const server = net.createServer().listen(0)
  await once(server, "listening")
  const { port } = server.address() as net.AddressInfo
  server.close()
  await once(server, "close")
  return port
}

const stopChild = async (
  child: ChildProcess,
  closed: Promise<unknown>,
): Promise<void> => {
  const forceKill = setTimeout(() => child.kill("SIGKILL"), 5000)
  child.kill("SIGTERM")
  await closed
  clearTimeout(forceKill)
}

/**
 * Boot the real, built server (`dist/index.js`) against the running dev-services
 * mosquitto broker, with the fake `playactor` binary first on PATH and one
 * statically-seeded device. Resolves once the seeded device's retained state
 * has been published (i.e. the server is fully up).
 */
export async function startServer(
  options: StartServerOptions = {},
): Promise<ServerHandle> {
  const deviceId = options.deviceId ?? `test-ps5-${randomSuffix()}`
  const deviceAddress = options.deviceAddress ?? "127.0.0.1"
  const deviceStatus = options.deviceStatus ?? "STANDBY"

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "ps5-mqtt-e2e-"))
  const fixtureDir = path.join(tmpBase, "fixtures")
  fs.mkdirSync(fixtureDir)
  const credentialPath = path.join(tmpBase, "credentials.json")

  if (options.realPlayactorCredentials) {
    fs.writeFileSync(
      credentialPath,
      JSON.stringify(options.realPlayactorCredentials),
    )
  }
  const playactorDir = options.realPlayactorCredentials
    ? REAL_PLAYACTOR_DIR
    : FAKE_PLAYACTOR_DIR

  const staticDevice = {
    id: deviceId,
    name: deviceId,
    address: { address: deviceAddress, port: 9295 },
    systemVersion: "00000000",
    type: "PS5",
    status: deviceStatus,
    available: true,
    transitioning: false,
  }

  // With port 0 the server would pick one itself, but it does not say which.
  const frontendPort = await findFreePort()

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${playactorDir}${path.delimiter}${process.env.PATH ?? ""}`,
    NODE_OPTIONS: PNP_NODE_OPTIONS,
    MQTT_HOST: "localhost",
    MQTT_PORT: "1883",
    CREDENTIAL_STORAGE_PATH: credentialPath,
    // Without it the server keeps PSN tokens in the developer's home folder.
    PSN_AUTH_STORE_DIR: tmpBase,
    PLAYACTOR_FIXTURE_DIR: fixtureDir,
    STATIC_DEVICES: JSON.stringify([staticDevice]),
    DISCOVERY_TOPIC: "homeassistant",
    // The server searches once as it starts, whatever the interval. Nothing
    // answers on 127.0.0.2, so it finds neither a real console on this network
    // nor the stand-in on 127.0.0.1. It would check either one in turn with the
    // seeded device, and one that is slow to answer holds up the other.
    DEVICE_DISCOVERY_BROADCAST_ADDRESS: options.discoveryAddress ?? "127.0.0.2",
    DEVICE_DISCOVERY_INTERVAL: "3600000",
    // Suppress PSN polling during the test.
    ACCOUNT_CHECK_INTERVAL: "3600000",
    DEVICE_CHECK_INTERVAL: String(options.deviceCheckInterval ?? 3600000),
    FRONTEND_PORT: String(frontendPort),
  }

  if (options.loginPasscode !== undefined) {
    env.LOGIN_PASSCODE = options.loginPasscode
  }
  if (options.logger !== undefined) {
    env.DEBUG = options.logger
  }
  if (options.optionsFile !== undefined) {
    env.CONFIG_PATH = path.join(tmpBase, "options.json")
    fs.writeFileSync(env.CONFIG_PATH, options.optionsFile)
  }
  if (options.psnAccounts !== undefined) {
    env.PSN_ACCOUNTS = options.psnAccounts
  }
  if (options.fakePsnUrl !== undefined) {
    env.FAKE_PSN_URL = options.fakePsnUrl
    env.NODE_OPTIONS += ` --import ${REDIRECT_PSN_URL}`
  }

  const child = spawn(process.execPath, ["dist/index.js"], {
    cwd: SERVER_DIR,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  })

  // Unlike "exit", "close" also waits for the last of the output.
  const closed = once(child, "close")

  const logs: string[] = []
  child.stdout?.on("data", (chunk: Buffer) => logs.push(chunk.toString()))
  child.stderr?.on("data", (chunk: Buffer) => logs.push(chunk.toString()))

  const mqtt = await createTestMqttClient("mqtt://localhost:1883")

  try {
    // Readiness: the seeded device's registration publishes retained state here.
    await mqtt.waitForMessage(`ps5-mqtt/${deviceId}`, () => true, 30000)
  } catch (error) {
    await mqtt.end()
    child.kill("SIGKILL")
    await closed
    fs.rmSync(tmpBase, { recursive: true, force: true })
    throw new Error(
      `Server did not become ready: ${(error as Error).message}\n` +
        `--- server output ---\n${logs.join("")}`,
      { cause: error },
    )
  }

  const stop = async (): Promise<void> => {
    await mqtt.end()
    await stopChild(child, closed)
    fs.rmSync(tmpBase, { recursive: true, force: true })
  }
  let stopping: Promise<void> | undefined

  return {
    deviceId,
    fixtureDir,
    credentialPath,
    webUrl: `http://127.0.0.1:${frontendPort}`,
    mqtt,
    log: () => logs.join(""),
    stop: () => (stopping ??= stop()),
  }
}
