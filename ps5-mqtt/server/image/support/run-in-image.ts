import { execFileSync } from "child_process"

/**
 * Run a program in the image PS5_MQTT_IMAGE names, the add-on or the
 * standalone one, and return what it prints.
 */
export function runInImage(entrypoint: string, args: string[]): string {
  const image = process.env.PS5_MQTT_IMAGE
  if (!image) {
    throw new Error("Set PS5_MQTT_IMAGE to the image to check.")
  }

  return execFileSync(
    "docker",
    ["run", "--rm", "--entrypoint", entrypoint, image, ...args],
    { encoding: "utf8" },
  ).trim()
}
