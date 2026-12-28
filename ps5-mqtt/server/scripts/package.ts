/**
 * Package the built ps5-mqtt application into a `.packaged/` directory that can
 * be copied as-is into the add-on and standalone Docker images, and
 * (optionally) build & tag the standalone image.
 *
 * The `.packaged/` directory contains the application tree, ready to be copied
 * into an image, and the server's production dependencies, ready to be
 * unpacked next to the server:
 *
 *   .packaged/
 *   ├── node_modules.tar
 *   └── app/
 *       ├── run.sh
 *       ├── server/
 *       │   ├── package.json
 *       │   └── dist/...
 *       └── client/
 *           └── dist/
 *               ├── index.html
 *               ├── client.js
 *               └── img/...
 *
 * The dependencies are installed here, at the versions in yarn.lock, and not
 * in the Dockerfiles: npm does not read yarn.lock, so an `npm install` there
 * ships whatever is newest on the registry when the image is built. One tree
 * serves every architecture because no production dependency has native code.
 *
 * `.packaged/` is purely an ephemeral Docker build context: when this script
 * builds the image itself (i.e. `PREPARE_ONLY` is not set), it removes
 * `.packaged/` again afterwards. Leaving the packaged `server/package.json`
 * lying around would otherwise confuse `yarn install`. When `PREPARE_ONLY=1`,
 * the caller is responsible for building the image (and for cleaning up
 * `.packaged/`) immediately afterwards.
 *
 * Environment variables:
 *   IMAGE         Image repository to tag (default: ps5-mqtt)
 *   TAG           Image tag (default: local)
 *   PREPARE_ONLY  When set to "1", only build `.packaged/` and skip docker build
 *   SKIP_BUILD    When set to "1", assume `yarn build` artifacts already exist
 */
import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SERVER_DIR = join(__dirname, "..") // ps5-mqtt/server
const APP_DIR = join(SERVER_DIR, "..") // ps5-mqtt
const ROOT_DIR = join(APP_DIR, "..") // repo root
const CLIENT_DIR = join(APP_DIR, "client")
const PACKAGED_DIR = join(SERVER_DIR, ".packaged")
const PACKAGED_APP_DIR = join(PACKAGED_DIR, "app")

const IMAGE = process.env.IMAGE || "ps5-mqtt"
const TAG = process.env.TAG || "local"

// 1. Ensure the application has been built.
if (process.env.SKIP_BUILD !== "1") {
  console.log("👨‍🏭 Building application (yarn build)...")
  execFileSync("yarn", ["build"], { cwd: ROOT_DIR, stdio: "inherit" })
}

const serverDist = join(SERVER_DIR, "dist", "index.js")
const clientDist = join(CLIENT_DIR, "dist", "client.js")

if (!existsSync(serverDist)) {
  console.error(`❌ Missing ${serverDist}. Run 'yarn build' first.`)
  process.exit(1)
}
if (!existsSync(clientDist)) {
  console.error(`❌ Missing ${clientDist}. Run 'yarn build' first.`)
  process.exit(1)
}

// 2. Assemble the packaged application tree.
console.log(`📦 Assembling ${PACKAGED_DIR}...`)
rmSync(PACKAGED_DIR, { recursive: true, force: true })
mkdirSync(join(PACKAGED_APP_DIR, "server"), { recursive: true })
mkdirSync(join(PACKAGED_APP_DIR, "client"), { recursive: true })

cpSync(join(SERVER_DIR, "run.sh"), join(PACKAGED_APP_DIR, "run.sh"))

cpSync(
  join(SERVER_DIR, "package.json"),
  join(PACKAGED_APP_DIR, "server", "package.json"),
)
cpSync(join(SERVER_DIR, "dist"), join(PACKAGED_APP_DIR, "server", "dist"), {
  recursive: true,
})

cpSync(join(CLIENT_DIR, "dist"), join(PACKAGED_APP_DIR, "client", "dist"), {
  recursive: true,
})

// 3. Install the server's production dependencies from yarn.lock. This runs in
// a copy of the project's manifests: in the working tree, an install with this
// linker would replace the PnP install.
console.log("🧶 Installing production dependencies from yarn.lock...")
const installDir = mkdtempSync(join(tmpdir(), "ps5-mqtt-install-"))
try {
  const { workspaces } = JSON.parse(
    readFileSync(join(ROOT_DIR, "package.json"), "utf-8"),
  ) as { workspaces: string[] }
  for (const file of [
    "package.json",
    "yarn.lock",
    ".yarnrc.yml",
    ...workspaces.map((workspace) => join(workspace, "package.json")),
  ]) {
    cpSync(join(ROOT_DIR, file), join(installDir, file))
  }

  execFileSync(
    "yarn",
    ["workspaces", "focus", "@ps5-mqtt/server", "--production"],
    {
      cwd: installDir,
      stdio: "inherit",
      env: {
        ...process.env,
        YARN_NODE_LINKER: "node-modules",
        YARN_NM_HOISTING_LIMITS: "workspaces",
        YARN_CACHE_FOLDER: join(ROOT_DIR, ".yarn", "cache"),
        // Every locked package is in the cache. Offline, a package that
        // yarn.lock does not pin fails the install instead of being resolved.
        YARN_ENABLE_NETWORK: "false",
      },
    },
  )

  // A tar, because .bin holds symlinks to executables: CI passes `.packaged/`
  // between jobs as an artifact, which keeps neither symlinks nor modes.
  execFileSync(
    "tar",
    [
      "-cf",
      join(PACKAGED_DIR, "node_modules.tar"),
      "-C",
      join(installDir, "ps5-mqtt", "server"),
      "node_modules",
    ],
    { stdio: "inherit" },
  )
} finally {
  rmSync(installDir, { recursive: true, force: true })
}

console.log(`✅ Packaged application tree ready at ${PACKAGED_DIR}`)

// 4. Optionally build the standalone image for the host architecture.
if (process.env.PREPARE_ONLY === "1") {
  process.exit(0)
}

try {
  console.log(`🏭 Building standalone image ${IMAGE}:${TAG}...`)
  execFileSync(
    "docker",
    [
      "build",
      "-t",
      `${IMAGE}:${TAG}`,
      "-f",
      join(SERVER_DIR, "Dockerfile"),
      SERVER_DIR,
    ],
    { stdio: "inherit" },
  )
  console.log(`✅ Built ${IMAGE}:${TAG}`)
} finally {
  rmSync(PACKAGED_DIR, { recursive: true, force: true })
}
