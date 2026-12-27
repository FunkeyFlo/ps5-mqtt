import { execFileSync } from "child_process"
import fs from "fs"
import path from "path"

const ADD_ONS_DIR = path.resolve(__dirname, "../../../../add-ons")
const ADD_ON_CONFIG = path.join(ADD_ONS_DIR, "ps5-mqtt", "config.yaml")
const START_SCRIPT = path.join(ADD_ONS_DIR, "common", "run.sh")

/** The `logger` option the add-on is installed with. */
export const defaultLogger = (): string => {
  const [, logger] =
    /^ {2}logger: "(.+)"$/m.exec(fs.readFileSync(ADD_ON_CONFIG, "utf8")) ?? []
  if (!logger) {
    throw new Error(`No default logger in ${ADD_ON_CONFIG}`)
  }
  return logger
}

// Runs the add-on's start script up to where it starts the server. bashio, the
// shell the script is written for, needs Home Assistant's Supervisor; it reads
// an option that is left empty as the text "null".
const START_WITH_EMPTY_LOGGER = `
  bashio::config() { [ "$1" = mqtt.host ] && echo localhost || echo null; }
  bashio::config.is_empty() { false; }
  bashio::addon.ingress_port() { echo 8645; }
  exec() { :; }
  source "$1" >&2
  printf %s "$DEBUG"
`

/** What the add-on logs when its `logger` option is left empty. */
export const emptyLogger = (): string =>
  execFileSync("bash", ["-c", START_WITH_EMPTY_LOGGER, "bash", START_SCRIPT], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
  })
