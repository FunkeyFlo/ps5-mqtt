import crypto from "crypto"
import dgram from "dgram"
import http from "http"
import type { AddressInfo } from "net"

import { INIT_KEYS } from "playactor/dist/remoteplay/crypto/keys"

import { FAKE_CREDENTIALS } from "./fake-remote-play"

// The port a PS5 is paired on, over UDP and then HTTP.
const REGISTRATION_PORT = 9295

/** The PIN the console shows on screen while it is being paired. */
export const FAKE_PIN = "12345678"

/** The keys the console hands out once it is paired. */
export const FAKE_REGISTRATION = FAKE_CREDENTIALS["0123456789AB"].registration

export interface FakePairing {
  /** Where the PSN stand-in listens. */
  psnUrl: string
  stop(): Promise<void>
}

const listen = (server: http.Server, port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", resolve)
  })

const close = (server: http.Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })

/** The console's keys, encrypted with its PIN as the answer to `request`. */
const encryptRegistration = (request: Buffer): Buffer => {
  const keyOffset = request[0x18d] & 0x1f
  const key = Buffer.from(
    Array.from({ length: 16 }, (_, i) => INIT_KEYS.PS5[i * 0x20 + keyOffset]),
  )
  key.writeUInt32BE((key.readUInt32BE(12) ^ Number(FAKE_PIN)) >>> 0, 12)

  const lines = Object.entries({
    // The console's IV is not reproduced here. In CFB mode that garbles the
    // first 16 bytes and nothing after them.
    Padding: "0123456789abcdef",
    ...FAKE_REGISTRATION,
  }).map(([name, value]) => `${name}: ${value}\r\n`)
  const cipher = crypto.createCipheriv("aes-128-cfb", key, Buffer.alloc(16))
  return Buffer.concat([cipher.update(lines.join("")), cipher.final()])
}

/**
 * Stand-in for what pairing a PS5 on 127.0.0.1 talks to: PSN's sign-in, and
 * the console handing out its keys to whoever has the PIN.
 */
export async function startFakePairing(): Promise<FakePairing> {
  const psn = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json")
    res.end(
      JSON.stringify(
        req.method === "POST"
          ? { access_token: "e2e-access-token" }
          : { user_id: "1234567890123456789" },
      ),
    )
  })
  await listen(psn, 0)

  const ps5 = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      const answer = encryptRegistration(Buffer.concat(chunks))
      res.setHeader("content-length", answer.length)
      res.end(answer)
    })
  })
  await listen(ps5, REGISTRATION_PORT)

  // playactor listens on the port it searches, so on one host its search never
  // leaves its own socket. Keep announcing the console instead.
  const announcer = dgram.createSocket("udp4")
  const announcing = setInterval(
    () => announcer.send("RES3", REGISTRATION_PORT, "127.0.0.1"),
    100,
  )

  return {
    psnUrl: `http://127.0.0.1:${(psn.address() as AddressInfo).port}`,
    async stop() {
      clearInterval(announcing)
      announcer.close()
      await close(ps5)
      await close(psn)
    },
  }
}
