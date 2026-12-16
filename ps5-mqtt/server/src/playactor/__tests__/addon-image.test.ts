import { readFileSync } from "fs"
import path from "path"

// https://github.com/FunkeyFlo/ps5-mqtt/issues/719
// The add-on must run the playactor version this server is written for: the
// standby retry matches playactor's error text, which changes between versions.
test("the add-on image runs the server's own playactor, not a global install", () => {
  const dockerfile = readFileSync(
    path.resolve(__dirname, "../../../../../add-ons/common/Dockerfile"),
    "utf8",
  )

  expect(dockerfile).not.toMatch(/npm (i|install|add)\b.*\bplayactor\b/)
  expect(dockerfile).toContain(
    'ENV PATH="/app/ps5-mqtt/server/node_modules/.bin:${PATH}"',
  )
})
