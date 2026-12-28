import { ServerHandle, startServer } from "./support/server-harness"

// A test server that searches the developer's network finds the real console
// there and keeps checking it.
describe("the search for consoles in the E2E tests (e2e)", () => {
  let server: ServerHandle

  afterEach(async () => {
    await server?.stop()
  })

  test("stays on loopback", async () => {
    server = await startServer({ logger: "playactor:discovery:udp" })

    const searched = () =>
      [...server.log().matchAll(/ send: .* to +(\S+) +: +\d+/g)].map(
        ([, address]) => address,
      )
    const deadline = Date.now() + 5000
    while (searched().length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await server.stop()

    expect(searched()).not.toEqual([])
    expect(searched().filter((address) => !/^127\./.test(address))).toEqual([])
  })
})
