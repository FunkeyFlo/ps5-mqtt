import { readFileSync } from "fs"
import path from "path"

import { runInImage } from "./support/run-in-image"

// CI tests the server with the dependency versions in yarn.lock, so the
// published images have to ship those versions. An install in the image that
// does not read yarn.lock takes whatever is newest on the npm registry, and
// can fail while a release is still reaching the registry's CDN.
const repoRoot = path.resolve(__dirname, "../../..")

const serverPackage = JSON.parse(
  readFileSync(path.join(repoRoot, "ps5-mqtt/server/package.json"), "utf8"),
) as { dependencies: Record<string, string> }

const lockedPackages = new Set(
  Array.from(
    readFileSync(path.join(repoRoot, "yarn.lock"), "utf8").matchAll(
      /^ {2}resolution: "(.+)@npm:(.+)"$/gm,
    ),
    ([, name, version]) => `${name}@${version}`,
  ),
)

const LIST_INSTALLED_PACKAGES = `
  const { globSync, readFileSync } = require("fs")
  const manifests = globSync("/app/ps5-mqtt/server/**/node_modules/{*,@*/*}/package.json")
  const packages = manifests.map((file) => JSON.parse(readFileSync(file, "utf8")))
  console.log(packages.map(({ name, version }) => name + "@" + version).join("\\n"))
`

test("the image ships the server's dependencies at the versions yarn.lock pins", () => {
  const installed = runInImage("node", ["-e", LIST_INSTALLED_PACKAGES]).split(
    "\n",
  )

  expect(installed.map((id) => id.slice(0, id.lastIndexOf("@")))).toEqual(
    expect.arrayContaining(Object.keys(serverPackage.dependencies)),
  )
  expect(installed.filter((id) => !lockedPackages.has(id))).toEqual([])
})
