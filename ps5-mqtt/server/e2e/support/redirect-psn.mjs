// Loaded into the server with `--import` while a test signs in to PSN. The
// server and playactor call PSN at fixed addresses, so those requests go to the
// stand-in at FAKE_PSN_URL (see ./fake-psn.ts and ./fake-pairing.ts) instead.
import http from "node:http"
import https from "node:https"
import process from "node:process"
import { URL } from "node:url"

const { fetch } = globalThis
const { request } = https

// playactor pairs a console through `https`.
https.request = (url, ...rest) =>
  url.hostname === "auth.api.sonyentertainmentnetwork.com"
    ? http.request(new URL(url.pathname, process.env.FAKE_PSN_URL), ...rest)
    : request(url, ...rest)

// The server tracks PSN accounts through `fetch`, which it uses for nothing else.
globalThis.fetch = (url, init) =>
  fetch(new URL(new URL(url).pathname, process.env.FAKE_PSN_URL), init)
