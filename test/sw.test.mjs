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
    match: async (req) => store.get(typeof req === "string" ? req : req.url),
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

test("activate carries vendor/ over from the old cache, so the libraries still work offline after an update", async () => {
  const lib = "https://x.test/vendor/pdf-lib.min.js", app = "https://x.test/app.js";
  const stores = { "file-converter-v0": new Map([[lib, new Response("lib")], [app, new Response("old app")]]), "file-converter-ffmpeg-core-0.12.10": new Map() };
  const url = (r) => (typeof r === "string" ? r : r.url);
  const open = async (k) => {
    const m = (stores[k] ??= new Map());
    return { keys: async () => [...m.keys()].map((u) => ({ url: u })), match: async (r) => m.get(url(r)), put: async (r, res) => { m.set(url(r), res); } };
  };
  const listeners = {};
  vm.runInNewContext(src, {
    self: { addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting: () => {}, clients: { claim: () => {} } },
    location: { origin: "https://x.test" }, URL, Response, Promise, setTimeout,
    caches: { open, keys: async () => Object.keys(stores), delete: async (k) => delete stores[k] },
  });
  let wait; listeners.activate({ waitUntil: (p) => { wait = p; } }); await wait;
  const LIBS = vm.runInNewContext(src + ";LIBS", { self: { addEventListener() {} } });
  assert.deepEqual(Object.keys(stores).sort(), [LIBS, "file-converter-ffmpeg-core-0.12.10"].sort());
  assert.equal(await stores[LIBS].get(lib).text(), "lib");
  assert.equal(stores[LIBS].has(app), false);   // the shell comes fresh from install, not from the old cache
});

test("vendor/ is cache first: a library used once is not downloaded again", async () => {
  const lib = "https://x.test/vendor/heic-to.js", got = [];
  const { listeners, store } = load({ net: async (req) => { got.push(req.url); return new Response("net lib"); } });
  const a = fetchEvent(lib);
  listeners.fetch(a.ev);
  assert.equal(await (await a.result()).text(), "net lib");
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(store.has(lib));
  const b = fetchEvent(lib);
  listeners.fetch(b.ev);
  assert.equal(await (await b.result()).text(), "net lib");
  assert.deepEqual(got, [lib]);   // the second use came from the cache
});

test("activate drops an older LIBS and carries nothing into a newer one", async () => {
  const src2 = src.replace(/const LIBS = "file-converter-libs-1"/, 'const LIBS = "file-converter-libs-2"');
  assert.notEqual(src2, src);
  const lib = "https://x.test/vendor/pdf-lib.min.js";
  const stores = { "file-converter-v12": new Map([[lib, new Response("old lib")]]), "file-converter-libs-1": new Map([[lib, new Response("old lib")]]) };
  const url = (r) => (typeof r === "string" ? r : r.url);
  const open = async (k) => {
    const m = (stores[k] ??= new Map());
    return { keys: async () => [...m.keys()].map((u) => ({ url: u })), match: async (r) => m.get(url(r)), put: async (r, res) => { m.set(url(r), res); } };
  };
  const listeners = {};
  vm.runInNewContext(src2, {
    self: { addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting: () => {}, clients: { claim: () => {} } },
    location: { origin: "https://x.test" }, URL, Response, Promise, setTimeout,
    caches: { open, keys: async () => Object.keys(stores), delete: async (k) => delete stores[k] },
  });
  let wait; listeners.activate({ waitUntil: (p) => { wait = p; } }); await wait;
  assert.deepEqual(Object.keys(stores), ["file-converter-libs-2"]);
  assert.equal(stores["file-converter-libs-2"].size, 0);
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

test("the offline shell holds every icon the manifest names (the maskable one too)", () => {
  const shell = vm.runInNewContext(src + ";SHELL", { self: { addEventListener() {} } });
  const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "manifest.webmanifest"), "utf8"));
  for (const icon of manifest.icons) assert.ok(shell.includes(icon.src), icon.src);
});
