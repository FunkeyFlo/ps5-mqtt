import { runInImage } from "./support/run-in-image"

// Nothing in the images compiles code or runs git or Python. With these
// packages the add-on's download is more than twice the size, and anyone who
// breaks into a running container finds the tools ready to use.
const BUILD_PACKAGES = ["make", "gcc", "g++", "linux-headers", "git", "python3"]

test("the image ships no compiler, kernel headers, git or Python", () => {
  const installed = runInImage("apk", ["info"]).split("\n")

  expect(installed.filter((name) => BUILD_PACKAGES.includes(name))).toEqual([])
})
