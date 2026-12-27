import { once } from "events"
import http from "http"
import type { AddressInfo } from "net"

/** The tokens PSN hands out for an NPSSO. */
export const FAKE_PSN_TOKENS = {
  access_token: "eyJhbGciOiJSUzI1NiJ9.e2e-access-token",
  refresh_token: "eyJhbGciOiJSUzI1NiJ9.e2e-refresh-token",
  expires_in: 3599,
  refresh_token_expires_in: 5183999,
}

export interface FakePsn {
  url: string
  /** The cookie of every sign-in so far. */
  signIns: (string | undefined)[]
  stop(): Promise<void>
}

/** Stand-in for the PSN calls that sign in an account and read its presence. */
export async function startFakePsn(): Promise<FakePsn> {
  const signIns: FakePsn["signIns"] = []

  const server = http.createServer((req, res) => {
    if (req.url?.endsWith("/oauth/authorize")) {
      signIns.push(req.headers.cookie)
      res.writeHead(302, {
        location: "com.scee.psxandroid.scecompcall://redirect/?code=v3.e2e",
      })
      res.end()
      return
    }

    res.setHeader("content-type", "application/json")
    if (req.url?.endsWith("/oauth/token")) {
      res.end(JSON.stringify(FAKE_PSN_TOKENS))
    } else if (req.url?.endsWith("/profile2")) {
      res.end(
        JSON.stringify({
          profile: { onlineId: "MyPsnUser", accountId: "1234567890123456789" },
        }),
      )
    } else {
      res.end(
        JSON.stringify({
          basicPresence: {
            availability: "unavailable",
            primaryPlatformInfo: { onlineStatus: "offline", platform: "PS5" },
          },
        }),
      )
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    signIns,
    async stop() {
      server.close()
      server.closeAllConnections()
      await once(server, "close")
    },
  }
}
