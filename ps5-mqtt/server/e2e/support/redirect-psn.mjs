// Loaded into the server with `--import` while a test pairs a console.
// playactor signs in to PSN at a fixed address, so requests to that host go to
// the stand-in at FAKE_PSN_URL (see ./fake-pairing.ts) instead.
import http from "node:http"
import https from "node:https"
import process from "node:process"
import { URL } from "node:url"

const request = https.request

https.request = (url, ...rest) =>
  url.hostname === "auth.api.sonyentertainmentnetwork.com"
    ? http.request(new URL(url.pathname, process.env.FAKE_PSN_URL), ...rest)
    : request(url, ...rest)
