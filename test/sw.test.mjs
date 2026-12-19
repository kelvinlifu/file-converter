// sw.js in node with stubbed caches / fetch: shell on install, network first, cache when offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "sw.js"), "utf8");

function load({ net }) {
  const store = new Map(), listeners = {};
  const cache = {
    addAll: async (urls) => { urls.forEach((u) => store.set(u, new Response("shell:" + u))); },
    put: async (req, res) => { store.set(typeof req === "string" ? req : req.url, res); },
  };
  const ctx = {
    self: { addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting: () => {}, clients: { claim: () => {} } },
    location: { origin: "https://x.test" },
    caches: {
      open: async () => cache,
      keys: async () => ["file-converter-v0", "file-converter-ffmpeg-core-0.12.10", "other"],
      delete: async (k) => { ctx.deleted.push(k); },
      match: async (req) => store.get(typeof req === "string" ? req : req.url),
    },
    fetch: net, URL, Response, Promise, setTimeout, deleted: [],
  };
  vm.runInNewContext(src, ctx);
  return { listeners, store, ctx };
}

function fetchEvent(url, mode = "no-cors") {
  let responded, waits = [];
  return {
    ev: { request: { method: "GET", url, mode }, respondWith: (p) => { responded = p; }, waitUntil: (p) => waits.push(p) },
    result: () => responded,
  };
}

test("activate removes old app caches but keeps the ffmpeg core", async () => {
  const { listeners, ctx } = load({ net: async () => new Response("x") });
  let wait; listeners.activate({ waitUntil: (p) => { wait = p; } }); await wait;
  assert.deepEqual(ctx.deleted, ["file-converter-v0"]);
});

test("network first, cached copy when offline, other origins untouched", async () => {
  let online = true;
  const { listeners, store } = load({ net: async (req) => { if (!online) throw new Error("offline"); return new Response("net:" + req.url); } });
  const a = fetchEvent("https://x.test/app.js");
  listeners.fetch(a.ev);
  assert.equal(await (await a.result()).text(), "net:https://x.test/app.js");
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(store.has("https://x.test/app.js"));
  online = false;
  const b = fetchEvent("https://x.test/app.js");
  listeners.fetch(b.ev);
  assert.equal(await (await b.result()).text(), "net:https://x.test/app.js");
  const c = fetchEvent("https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.wasm");
  listeners.fetch(c.ev);
  assert.equal(c.result(), undefined);
});
