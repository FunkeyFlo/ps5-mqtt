import { readFileSync } from "fs"
import path from "path"

import { runInImage } from "./support/run-in-image"

// The published images have to run the Node.js release the project builds and
// tests on: package.json's engines.node, which CI's setup-node reads. The
// Dockerfiles name their Node.js image on their own. sync-node-version.yml
// moves package.json along with Dependabot's updates to them; for any other
// edit, only this check keeps the two equal.
const rootPackage = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8"),
) as { engines: { node: string } }

test("the image runs the Node.js release package.json pins", () => {
  expect(runInImage("node", ["-p", "process.version"])).toBe(
    `v${rootPackage.engines.node}`,
  )
})

// The server drives the console through the playactor CLI, a Node script that
// finds node on PATH, so it has to start on the image's Node.js as well.
test("the image's playactor CLI starts on that Node.js", () => {
  expect(runInImage("playactor", ["--version"])).toMatch(
    /^playactor v\d+\.\d+\.\d+$/,
  )
})
