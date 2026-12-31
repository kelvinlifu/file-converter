// Drives index.html in Chromium with the real libraries in vendor/ and checks what each tab produces.
// Run with `npm test` (see CLAUDE.md, Testing). No request leaves the machine: ffmpeg's core, which the page
// fetches from jsDelivr, is answered from node_modules/@ffmpeg/core.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const PDFLib = require("pdf-lib");
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = (name) => path.join(root, "test", "fixtures", name);
const coreDir = path.join(root, "node_modules", "@ffmpeg", "core", "dist", "esm");
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".webmanifest": "application/manifest+json", ".png": "image/png",
};
const SHEETJS_URL = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
const SHEETJS_FILE = process.env.SHEETJS_FILE && fs.existsSync(process.env.SHEETJS_FILE) ? process.env.SHEETJS_FILE : null;
const XLSX = SHEETJS_FILE ? require(SHEETJS_FILE) : null;
const noSheet = SHEETJS_FILE ? false : "SHEETJS_FILE not set";
let server, base, browser;

before(async () => {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(root, p === "/" ? "index.html" : p);
    if (!file.startsWith(root)) { res.writeHead(403); res.end(); return; }
    fs.readFile(file, (err, data) => {
      res.writeHead(err ? 404 : 200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      res.end(data);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function open(contextOptions) {
  const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: true, ...contextOptions });
  const page = await context.newPage();
  const errors = [], outside = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let coreHits = 0;
  await page.route("https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/*", async (r) => {
    coreHits++;
    const name = path.basename(new URL(r.request().url()).pathname);
    await r.fulfill({
      status: 200, path: path.join(coreDir, name),
      headers: { "access-control-allow-origin": "*", "content-type": name.endsWith(".wasm") ? "application/wasm" : "text/javascript" },
    });
  });
  let sheetHits = 0;
  await page.route(SHEETJS_URL, async (r) => {
    sheetHits++;
    if (!SHEETJS_FILE) return r.abort();
    await r.fulfill({ status: 200, path: SHEETJS_FILE, headers: { "access-control-allow-origin": "*", "content-type": "text/javascript" } });
  });
  // Anything else outside this test server would mean a file left the page: fail it and remember it.
  await page.route((url) => !url.href.startsWith(base) && !url.href.startsWith("https://cdn.jsdelivr.net/npm/@ffmpeg/core@") && url.href !== SHEETJS_URL, async (r) => {
    outside.push(r.request().url()); await r.abort();
  });
  await page.goto(base);
  return { page, context, errors, outside, coreHits: () => coreHits, sheetHits: () => sheetHits };
}

// The bytes behind the n-th result's download link.
async function resultBytes(page, list, n = 0) {
  const arr = await page.evaluate(async ([list, n]) => {
    const a = document.querySelectorAll(`#${list} a.dl`)[n];
    const b = await (await fetch(a.href)).arrayBuffer();
    return Array.from(new Uint8Array(b));
  }, [list, n]);
  return Uint8Array.from(arr);
}
// Click the option's label, as a person would (the radio itself is visually hidden under its text).
const pick = (page, name, value) => page.click(`label:has(> input[name="${name}"][value="${value}"])`);
const resultNames = (page, list) => page.$$eval(`#${list} .n`, (els) => els.map((e) => e.textContent));
const blobType = (page, list, n = 0) => page.evaluate(async ([list, n]) => {
  const a = document.querySelectorAll(`#${list} a.dl`)[n];
  return (await (await fetch(a.href)).blob()).type;
}, [list, n]);

// Holds requests whose address ends in `suffix` until release(); asked resolves once one has come in.
async function hold(page, suffix) {
  let asked, release;
  const seen = new Promise((r) => (asked = r)), held = new Promise((r) => (release = r));
  await page.route((url) => url.href.endsWith(suffix), async (r) => { asked(); await held; await r.fallback(); });
  return { asked: seen, release };
}

async function makePdf(pages) {
  const doc = await PDFLib.PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 300]).drawText("p" + (i + 1), { x: 20, y: 250, size: 24 });
  return Buffer.from(await doc.save());
}

test("images: PNG and JPG to WebP, resized, with a zip of both", async () => {
  const { page, context, errors, outside } = await open();
  await page.setInputFiles("#imgFiles", [fixture("photo.png"), fixture("photo.jpg")]);
  assert.equal(await page.$$eval("#imgPicked li", (l) => l.length), 2);
  await pick(page, "imgFmt", "webp");
  await page.selectOption("#imgMax", "800");
  await page.click("#imgGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("imgStatus").textContent));
  assert.deepEqual(await resultNames(page, "imgResults"), ["photo.webp", "photo (2).webp"]);
  assert.equal(await blobType(page, "imgResults", 0), "image/webp");
  assert.match(await page.textContent("#imgResults .s"), /64×48/);   // never made bigger
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#imgAll button")]);
  const zip = fs.readFileSync(await download.path());
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt16LE(zip.length - 12), 2);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("images: HEIC to JPG through heic-to, and PNG to JPG shrinks with 長邊最多", async () => {
  const { page, context, errors, outside } = await open();
  await page.setInputFiles("#imgFiles", [fixture("photo.heic")]);
  await page.click("#imgGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("imgStatus").textContent), null, { timeout: 60000 });
  assert.deepEqual(await resultNames(page, "imgResults"), ["photo.jpg"]);
  assert.equal(await blobType(page, "imgResults"), "image/jpeg");
  assert.match(await page.textContent("#imgResults .s"), /64×48/);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("images: a file that isn't a picture fails on its own line", async () => {
  const { page, context } = await open();
  await page.setInputFiles("#imgFiles", [{ name: "note.png", mimeType: "image/png", buffer: Buffer.from("not an image") },
    { name: "photo.png", mimeType: "image/png", buffer: fs.readFileSync(fixture("photo.png")) }]);
  await page.click("#imgGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("imgStatus").textContent));
  assert.match(await page.textContent("#imgStatus"), /完成 1 張，1 張失敗/);
  assert.match(await page.textContent("#imgResults li.bad"), /讀不了這張圖片/);
  // the failed row's picture is the drawn cross (no ✕ character from the font), 24 px, hidden from screen readers
  const bad = await page.$eval("#imgResults li.bad .thumb", (t) => [t.textContent, t.querySelectorAll("svg[aria-hidden='true'] path").length, Math.round(t.querySelector("svg").getBoundingClientRect().width)]);
  assert.deepEqual(bad, ["", 1, 24]);
  await context.close();
});

test("images: on a phone a 200 MP picture is refused by its header before it is decoded", async () => {
  const { page, context, errors } = await open({ userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36" });
  // Only the PNG header (20000×10000) and no picture data: a decode would fail with 讀不了, the size check comes first
  const ihdr = Buffer.alloc(25); ihdr.writeUInt32BE(13, 0); ihdr.write("IHDR", 4); ihdr.writeUInt32BE(20000, 8); ihdr.writeUInt32BE(10000, 12); ihdr[16] = 8; ihdr[17] = 2;
  const huge = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.alloc(64)]);
  await page.setInputFiles("#imgFiles", [{ name: "huge.png", mimeType: "image/png", buffer: huge },
    { name: "photo.png", mimeType: "image/png", buffer: fs.readFileSync(fixture("photo.png")) }]);
  await page.click("#imgGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("imgStatus").textContent));
  assert.match(await page.textContent("#imgStatus"), /完成 1 張，1 張失敗/);
  assert.match(await page.textContent("#imgResults li.bad"), /200 百萬像素（20000×10000）/);
  assert.deepEqual(errors, []);
  await context.close();
});

test("images: picking more while a batch runs doesn't start a second batch into the same results", async () => {
  const { page, context, errors, outside } = await open();
  const heic = await hold(page, "/vendor/heic-to.js");
  await page.setInputFiles("#imgFiles", [fixture("photo.heic")]);
  await page.click("#imgGo");
  await heic.asked;
  await page.setInputFiles("#imgFiles", [fixture("photo.png")]);
  assert.equal(await page.$$eval("#imgPicked li", (l) => l.length), 2);
  assert.equal(await page.isDisabled("#imgGo"), true);
  heic.release();
  await page.waitForFunction(() => /完成/.test(document.getElementById("imgStatus").textContent), null, { timeout: 60000 });
  assert.deepEqual(await resultNames(page, "imgResults"), ["photo.jpg"]);
  assert.equal(await page.isDisabled("#imgGo"), false);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("PDF: pictures into one PDF, a page each", async () => {
  const { page, context, errors, outside } = await open();
  await page.click("#tab-pdf");
  await page.setInputFiles("#i2pFiles", [fixture("photo.jpg"), fixture("photo.png")]);
  await page.click("#i2pPicked li:nth-child(2) button[aria-label^='往上移']");
  assert.match(await page.textContent("#i2pPicked li:first-child"), /1\. photo\.png/);
  // the list was rebuilt: focus stays with the moved file (its ↑ is off now, so ↓)
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "往下移：photo.png");
  // ↑ ↓ ✕ are drawn line icons (no font characters), 18 px, named by aria-label
  const icons = await page.$$eval("#i2pPicked li:first-child button", (bs) => bs.map((b) => [b.textContent, b.querySelectorAll("svg path").length, Math.round(b.querySelector("svg").getBoundingClientRect().width)]));
  assert.deepEqual(icons, [["", 1, 18], ["", 1, 18], ["", 1, 18]]);
  await pick(page, "i2pPage", "a4");
  await page.click("#i2pGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("pdfStatus").textContent));
  const doc = await PDFLib.PDFDocument.load(await resultBytes(page, "pdfResults"));
  assert.equal(doc.getPageCount(), 2);
  assert.match(await page.getAttribute("#pdfResults a.dl", "aria-label"), /^下載 photo/);
  assert.ok(Math.abs(doc.getPage(0).getHeight() - 595.28) < 0.1);   // landscape A4 for a landscape photo
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("PDF: chosen pages to PNG", async () => {
  const { page, context, errors, outside } = await open();
  await page.click("#tab-pdf");
  await page.click("button[data-mode='pdf2img']");
  await page.setInputFiles("#p2iFile", [{ name: "報告.pdf", mimeType: "application/pdf", buffer: await makePdf(3) }]);
  await pick(page, "p2iFmt", "png");
  await page.fill("#p2iPages", "2-3");
  await page.click("#p2iGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("pdfStatus").textContent), null, { timeout: 30000 });
  assert.deepEqual(await resultNames(page, "pdfResults"), ["報告-p2.png", "報告-p3.png"]);
  assert.equal(await blobType(page, "pdfResults"), "image/png");
  assert.match(await page.textContent("#pdfResults .s"), /400×600/);   // scale 2 (高)
  await page.fill("#p2iPages", "9");
  await page.waitForFunction(() => !document.getElementById("p2iGo").disabled, null, { timeout: 5000 });   // usable again after a run
  await page.click("#p2iGo");
  await page.waitForFunction(() => document.getElementById("pdfStatus").classList.contains("err"));
  assert.match(await page.textContent("#pdfStatus"), /這份 PDF 有 3 頁/);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

// How much of each result picture is drawn on (not close to white), 0..1
const inked = (page, list) => page.$$eval(`#${list} a.dl`, (as) => Promise.all(as.map(async (a) => {
  const bmp = await createImageBitmap(await (await fetch(a.href)).blob());
  const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext("2d"); ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.min(d[i], d[i + 1], d[i + 2]) < 128) n++;
  return n / (c.width * c.height);
})));
const resultNotes = (page, list) => page.$$eval(`#${list} .s`, (els) => els.map((e) => e.textContent));
async function pdfToPng(page, file) {
  await page.click("#tab-pdf");
  await page.click("button[data-mode='pdf2img']");
  await page.setInputFiles("#p2iFile", fixture(file));
  await pick(page, "p2iFmt", "png");
  await page.click("#p2iGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("pdfStatus").textContent) || document.getElementById("pdfStatus").classList.contains("err"), null, { timeout: 30000 });
}

test("PDF to pictures: Chinese text and symbols whose font isn't in the PDF are drawn", async () => {
  const { page, context, errors, outside } = await open();
  await pdfToPng(page, "cjk.pdf");   // Big5 and UTF-16 encoded Chinese, ZapfDingbats; none embedded
  assert.equal(await page.textContent("#pdfStatus"), "完成 3 頁");
  (await inked(page, "pdfResults")).forEach((r, i) => assert.ok(r > 0.01, `page ${i + 1}: ${r}`));
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("PDF to pictures: JPEG 2000 and JBIG2 pictures are drawn; a page with one that can't be read says so", async () => {
  const { page, context, errors, outside } = await open();
  await pdfToPng(page, "pics.pdf");   // JPEG 2000, JBIG2, a cut-off JPEG 2000
  assert.match(await page.textContent("#pdfStatus"), /^完成 3 頁，其中 1 頁可能有字或圖沒畫出來/);
  const ink = await inked(page, "pdfResults"), notes = await resultNotes(page, "pdfResults");
  assert.ok(ink[0] > 0.5 && ink[1] > 0.2, ink.join());
  assert.deepEqual(notes.map((t) => /沒畫出來/.test(t)), [false, false, true]);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("PDF to pictures: when the table for Chinese text doesn't download, the page says so instead of just 完成", async () => {
  const { page, context, errors } = await open();
  await page.route((url) => url.pathname.includes("/cmaps/"), (r) => r.abort());
  await pdfToPng(page, "cjk.pdf");
  assert.match(await page.textContent("#pdfStatus"), /可能有字或圖沒畫出來.*連上網路/);
  assert.match((await resultNotes(page, "pdfResults"))[0], /沒畫出來/);
  assert.deepEqual(errors, []);
  await context.close();
});

test("PDF: merge keeps the order and every page; a broken file is named", async () => {
  const { page, context, errors, outside } = await open();
  await page.click("#tab-pdf");
  await page.click("button[data-mode='merge']");
  await page.setInputFiles("#mrgFiles", [
    { name: "a.pdf", mimeType: "application/pdf", buffer: await makePdf(2) },
    { name: "b.pdf", mimeType: "application/pdf", buffer: await makePdf(1) },
  ]);
  await page.click("#mrgGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("pdfStatus").textContent));
  assert.match(await page.textContent("#pdfStatus"), /共 3 頁/);
  assert.equal((await PDFLib.PDFDocument.load(await resultBytes(page, "pdfResults"))).getPageCount(), 3);
  await page.setInputFiles("#mrgFiles", [{ name: "壞掉.pdf", mimeType: "application/pdf", buffer: Buffer.from("hello, not a pdf") }]);
  await page.click("#mrgGo");
  await page.waitForFunction(() => document.getElementById("pdfStatus").classList.contains("err"));
  assert.match(await page.textContent("#pdfStatus"), /壞掉\.pdf 讀不了/);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("PDF: while one mode runs, picking files in it or another mode doesn't let a second run start", async () => {
  const { page, context, errors, outside } = await open();
  const lib = await hold(page, "/vendor/pdf-lib.min.js");
  await page.click("#tab-pdf");
  await page.click("button[data-mode='merge']");
  await page.setInputFiles("#mrgFiles", [
    { name: "a.pdf", mimeType: "application/pdf", buffer: await makePdf(2) },
    { name: "b.pdf", mimeType: "application/pdf", buffer: await makePdf(1) },
  ]);
  await page.click("#mrgGo");
  await lib.asked;
  await page.setInputFiles("#mrgFiles", [{ name: "c.pdf", mimeType: "application/pdf", buffer: await makePdf(1) }]);
  assert.equal(await page.isDisabled("#mrgGo"), true);
  await page.click("button[data-mode='img2pdf']");
  await page.setInputFiles("#i2pFiles", [fixture("photo.jpg")]);
  assert.equal(await page.isDisabled("#i2pGo"), true);   // the modes share the results and the status line
  lib.release();
  await page.waitForFunction(() => /完成/.test(document.getElementById("pdfStatus").textContent));
  assert.match(await page.textContent("#pdfStatus"), /共 3 頁/);
  assert.equal(await page.isDisabled("#i2pGo"), false);
  assert.equal(await page.isDisabled("#mrgGo"), false);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("video: MP4 to MP3 and GIF with ffmpeg.wasm; the core downloads once", { timeout: 240000 }, async () => {
  const { page, context, errors, outside, coreHits } = await open();
  await page.click("#tab-video");
  await page.setInputFiles("#vidFile", fixture("clip.mp4"));
  await pick(page, "vidFmt", "mp3");
  // The status line is aria-live: a number that keeps changing (bytes downloaded, 轉換中 NN%) must be in an aria-hidden part, or it is read out every time
  await page.evaluate(() => {
    window.counted = [];
    new MutationObserver(() => {
      const el = document.getElementById("vidStatus");
      if (/\d/.test(el.textContent)) window.counted.push(/\d/.test(Array.from(el.childNodes).filter((n) => !(n.nodeType === 1 && n.getAttribute("aria-hidden") === "true")).map((n) => n.textContent).join("")));
    }).observe(document.getElementById("vidStatus"), { childList: true, subtree: true, characterData: true });
  });
  await page.click("#vidGo");
  await page.waitForFunction(() => /完成|轉不了|失敗/.test(document.getElementById("vidStatus").textContent), null, { timeout: 180000 });
  assert.equal(await page.textContent("#vidStatus"), "完成");
  const counted = await page.evaluate(() => window.counted);
  assert.ok(counted.length > 0);                       // the download's bytes at least
  assert.deepEqual(counted.filter((spoken) => spoken), []);
  assert.equal(await page.getAttribute("#vidBar", "role"), "progressbar");
  assert.deepEqual(await resultNames(page, "vidResults"), ["clip.mp3"]);
  const mp3 = await resultBytes(page, "vidResults");
  assert.ok(mp3.length > 1000 && (mp3[0] === 0x49 || mp3[0] === 0xFF));   // "ID3" tag or a frame header
  assert.equal(coreHits(), 2);

  await pick(page, "vidFmt", "gif");
  await page.fill("#vidLen", "0.5");
  await page.click("#vidGo");
  await page.waitForFunction(() => document.querySelector("#vidResults .n")?.textContent === "clip.gif" || /轉不了|失敗/.test(document.getElementById("vidStatus").textContent), null, { timeout: 120000 });
  const gif = await resultBytes(page, "vidResults");
  assert.equal(Buffer.from(gif.subarray(0, 6)).toString(), "GIF89a");
  assert.equal(coreHits(), 2);   // loaded once per page

  // An odd width and height (161×121, as a cropped phone clip can be) still converts to MP4: x264 needs them even
  await page.setInputFiles("#vidFile", fixture("odd.mp4"));
  await pick(page, "vidFmt", "mp4");
  await page.fill("#vidLen", "");
  await page.click("#vidGo");
  await page.waitForFunction(() => document.querySelector("#vidResults .n")?.textContent === "odd.mp4" || /轉不了|失敗/.test(document.getElementById("vidStatus").textContent), null, { timeout: 120000 });
  assert.equal(await page.textContent("#vidStatus"), "完成");
  const mp4 = await resultBytes(page, "vidResults");
  assert.equal(Buffer.from(mp4.subarray(4, 8)).toString(), "ftyp");

  // 480p is the short side: a portrait 540×960 clip becomes 480×854 (it was 270×480). WebM, which this Chromium can read the size of
  await page.setInputFiles("#vidFile", fixture("portrait.mp4"));
  await pick(page, "vidFmt", "webm");
  await page.selectOption("#vidSize", "480");
  await page.click("#vidGo");
  await page.waitForFunction(() => document.querySelector("#vidResults .n")?.textContent === "portrait.webm" || /轉不了|失敗/.test(document.getElementById("vidStatus").textContent), null, { timeout: 120000 });
  assert.equal(await page.textContent("#vidStatus"), "完成");
  await page.waitForFunction(() => document.querySelector("#vidResults video").videoWidth > 0);
  assert.deepEqual(await page.$eval("#vidResults video", (v) => [v.videoWidth, v.videoHeight]), [480, 854]);

  // A second page reads the core from the Cache API, not the network.
  const second = await context.newPage();
  await second.route("https://cdn.jsdelivr.net/**", (r) => { outside.push("second:" + r.request().url()); return r.abort(); });
  await second.goto(base);
  await second.click("#tab-video");
  await second.setInputFiles("#vidFile", fixture("clip.mp4"));
  await pick(second, "vidFmt", "mp3");
  await second.click("#vidGo");
  await second.waitForFunction(() => /完成|轉不了|失敗/.test(document.getElementById("vidStatus").textContent), null, { timeout: 180000 });
  assert.equal(await second.textContent("#vidStatus"), "完成");
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("video: start/length that make no sense are caught before anything loads", async () => {
  const { page, context, coreHits } = await open();
  await page.click("#tab-video");
  await page.setInputFiles("#vidFile", fixture("clip.mp4"));
  await page.fill("#vidStart", "1:99");
  await page.click("#vidGo");
  assert.match(await page.textContent("#vidStatus"), /看不懂/);
  assert.equal(coreHits(), 0);
  await context.close();
});

test("video: an ffmpeg core that isn't the pinned version's bytes is refused, and not kept in the cache", async () => {
  const { page, context, errors, outside } = await open();
  const CORE_JS = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.js";
  await page.route(CORE_JS, (r) => r.fulfill({ status: 200, body: "self.tampered = true;", headers: { "access-control-allow-origin": "*", "content-type": "text/javascript" } }));
  await page.click("#tab-video");
  await page.setInputFiles("#vidFile", fixture("clip.mp4"));
  await pick(page, "vidFmt", "mp3");
  await page.click("#vidGo");
  await page.waitForFunction(() => document.getElementById("vidStatus").classList.contains("err"), null, { timeout: 60000 });
  assert.match(await page.textContent("#vidStatus"), /跟預期的不一樣/);
  assert.equal(await page.evaluate(async (u) => !!(await (await caches.open("file-converter-ffmpeg-core-0.12.10")).match(u)), CORE_JS), false);
  assert.equal(await page.isDisabled("#vidGo"), false);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("video: 取消 during the first download, then 開始轉換 again: one download, one result", { timeout: 240000 }, async () => {
  const { page, context, errors, outside, coreHits } = await open();
  const wasm = await hold(page, "/ffmpeg-core.wasm");
  await page.click("#tab-video");
  await page.setInputFiles("#vidFile", fixture("clip.mp4"));
  await pick(page, "vidFmt", "mp3");
  await page.click("#vidGo");
  await wasm.asked;
  await page.click("#vidCancel");
  assert.equal(await page.textContent("#vidStatus"), "已取消");
  await page.click("#vidGo");
  wasm.release();
  await page.waitForFunction(() => /完成|轉不了|失敗/.test(document.getElementById("vidStatus").textContent), null, { timeout: 180000 });
  assert.equal(await page.textContent("#vidStatus"), "完成");
  assert.deepEqual(await resultNames(page, "vidResults"), ["clip.mp3"]);
  assert.equal(coreHits(), 2);   // ffmpeg-core.js and the wasm, once each: the second start waited for the first download
  assert.equal(await page.isHidden("#vidCancel"), true);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("video: ffmpeg breaking off mid-run (out of memory) is dropped, so the next try works", { timeout: 240000 }, async () => {
  const { page, context, errors, outside, coreHits } = await open();
  // The first ffmpeg worker answers every EXEC with the error an aborted core gives (as after running out of memory), as a broken one would keep doing
  await page.addInitScript(() => {
    const Real = window.Worker;
    window.__workers = 0;
    window.Worker = function (url, opts) {
      const w = new Real(url, opts);
      if (++window.__workers === 1) {
        const post = w.postMessage.bind(w);
        w.postMessage = (msg, trans) => {
          if (msg && msg.type === "EXEC") { setTimeout(() => w.onmessage({ data: { id: msg.id, type: "ERROR", data: "RuntimeError: Aborted(OOM)" } }), 0); return; }
          return post(msg, trans);
        };
      }
      return w;
    };
    window.Worker.prototype = Real.prototype;
  });
  await page.reload();
  await page.click("#tab-video");
  await page.setInputFiles("#vidFile", fixture("clip.mp4"));
  await pick(page, "vidFmt", "mp3");
  await page.click("#vidGo");
  await page.waitForFunction(() => /完成|轉不了|失敗|中斷/.test(document.getElementById("vidStatus").textContent), null, { timeout: 180000 });
  assert.match(await page.textContent("#vidStatus"), /中斷了/);
  assert.equal(await page.isEnabled("#vidGo"), true);
  await page.click("#vidGo");
  await page.waitForFunction(() => /完成|轉不了|失敗|中斷/.test(document.getElementById("vidStatus").textContent), null, { timeout: 180000 });
  assert.equal(await page.textContent("#vidStatus"), "完成");
  assert.deepEqual(await resultNames(page, "vidResults"), ["clip.mp3"]);
  assert.equal(await page.evaluate(() => window.__workers), 2);
  assert.equal(coreHits(), 2);   // the fresh copy came from the Cache API, not a second download
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("tabs: the last tab opened comes back", async () => {
  const { page, context } = await open();
  await page.click("#tab-pdf");
  await page.reload();
  assert.equal(await page.isVisible("#pane-pdf"), true);
  assert.equal(await page.isVisible("#pane-image"), false);
  await context.close();
});

test("look: an empty file list, status line and results leave no blank gap in the card", async () => {
  const { page, context, errors } = await open({ viewport: { width: 390, height: 844 } });   // a phone: one column
  const gaps = () => page.evaluate(() => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect();
    return { top: Math.round(box("#pane-image .field").top - box("#imgDrop").bottom), bottom: Math.round(box("#pane-image").bottom - box("#imgGo").bottom) };
  });
  assert.deepEqual(await gaps(), { top: 14, bottom: 17 });   // one 14 px gap; 16 px padding + 1 px border
  await page.setInputFiles("#imgFiles", [fixture("photo.png")]);
  assert.equal(await page.isVisible("#imgPicked"), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test("look: a finished picture's thumbnail sits on a checkerboard; controls aren't selected by a long press, file names still are", async () => {
  const { page, context, errors, outside } = await open({ viewport: { width: 390, height: 844 } });
  await page.setInputFiles("#imgFiles", [fixture("photo.png")]);
  await pick(page, "imgFmt", "png");
  await page.click("#imgGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("imgStatus").textContent));
  const thumb = await page.$eval("#imgResults img.thumb", (e) => { const s = getComputedStyle(e); return { bg: s.backgroundImage, fit: s.objectFit, w: e.getBoundingClientRect().width, h: e.getBoundingClientRect().height }; });
  assert.match(thumb.bg, /conic-gradient/);
  assert.equal(thumb.fit, "cover");
  assert.deepEqual([thumb.w, thumb.h], [56, 56]);
  const sel = (q) => page.$eval(q, (e) => getComputedStyle(e).userSelect);
  for (const q of ["#tab-pdf", "#imgGo", "#imgDrop", "label:has(> input[name='imgFmt'])", "label.check"]) assert.equal(await sel(q), "none", q);
  for (const q of ["#imgResults .n", "#imgResults .s", "#imgStatus", "#vidStart", "#p2iPages"]) assert.notEqual(await sel(q), "none", q);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("look: a status line's running number (12.3 MB / 32 MB, 37%) has digits of one width, the words around it don't", async () => {
  const { page, context, errors, outside } = await open();
  // the part setCounting keeps rewriting is the .count span; build the same shape it does
  const look = await page.evaluate(() => {
    const el = document.getElementById("vidStatus");
    el.textContent = "下載轉檔程式 ";
    const sp = document.createElement("span"); sp.className = "count"; sp.textContent = "12.3 MB / 32 MB"; el.appendChild(sp);
    el.appendChild(document.createTextNode("（只有第一次）"));
    return { count: getComputedStyle(sp).fontVariantNumeric, line: getComputedStyle(el).fontVariantNumeric };
  });
  assert.equal(look.count, "tabular-nums");
  assert.equal(look.line, "normal");
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("look: the 畫質 slider sits level with the 長邊最多 list beside it, and a button that is off looks off", async () => {
  const { page, context, errors } = await open({ viewport: { width: 390, height: 844 } });
  const level = () => page.evaluate(() => {
    const r = (id) => document.getElementById(id).getBoundingClientRect();
    const q = r("imgQuality"), m = r("imgMax");
    return { top: Math.round(q.top - m.top), bottom: Math.round(q.bottom - m.bottom) };
  });
  assert.deepEqual(await level(), { top: 0, bottom: 0 });
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.deepEqual(await level(), { top: 0, bottom: 0 });
  const off = await page.evaluate(() => {
    const b = document.createElement("button"); b.className = "ghost"; b.disabled = true; document.body.appendChild(b);
    const o = getComputedStyle(b).opacity; b.remove(); return o;
  });
  assert.equal(off, "0.35");   // 全部打包下載 while the zip is being made, like 開始轉換 when it can't start
  assert.deepEqual(errors, []);
  await context.close();
});

test("look: on a computer the files and the options sit side by side and the results two to a row; a phone keeps one column", async () => {
  const { page, context, errors, outside } = await open({ viewport: { width: 1280, height: 800 } });
  const box = (sel) => page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), bottom: Math.round(r.bottom) }; }, sel);
  const drop = await box("#imgDrop"), field = await box("#pane-image .field"), pane = await box("#pane-image"), setup = await box("#pane-image .setup");
  assert.ok(field.x >= drop.x + drop.w, JSON.stringify({ drop, field }));
  assert.equal(field.y, drop.y);
  assert.ok(pane.w <= 1040, JSON.stringify(pane));
  assert.equal(pane.bottom - setup.bottom, 17);   // still no blank band under the button: 16 px padding + 1 px border
  await page.setInputFiles("#imgFiles", [fixture("photo.png"), fixture("photo.jpg")]);
  await page.click("#imgGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("imgStatus").textContent));
  const [a, b] = await page.$$eval("#imgResults li", (l) => l.map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }; }));
  assert.equal(a.y, b.y); assert.ok(b.x > a.x, JSON.stringify({ a, b }));
  await page.setViewportSize({ width: 390, height: 844 });
  const drop2 = await box("#imgDrop"), field2 = await box("#pane-image .field");
  assert.equal(field2.x, drop2.x); assert.ok(field2.y > drop2.bottom, JSON.stringify({ drop2, field2 }));
  const [a2, b2] = await page.$$eval("#imgResults li", (l) => l.map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }; }));
  assert.equal(a2.x, b2.x); assert.ok(b2.y > a2.y);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("look: a light system setting gets a light ground and dark text; dark stays the night-sky look", async () => {
  for (const colorScheme of ["light", "dark"]) {
    const { page, context, errors } = await open({ colorScheme });
    const c = await page.evaluate(() => {
      const rgb = (s) => s.match(/[\d.]+/g).slice(0, 3).map(Number);
      const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
      const ground = rgb(getComputedStyle(document.documentElement).backgroundColor);
      const ink = rgb(getComputedStyle(document.body).color);
      const muted = rgb(getComputedStyle(document.querySelector("header p")).color);
      const go = getComputedStyle(document.getElementById("imgGo"));
      const meta = [...document.querySelectorAll('meta[name="theme-color"]')].find((m) => !m.media || matchMedia(m.media).matches);
      // a text field's hint (例如 65，不填＝從頭) on the field over the card over the ground
      const rgba = (s) => { const v = s.match(/[\d.]+/g).map(Number); return [v.slice(0, 3), v.length > 3 ? v[3] : 1]; };
      const over = ([c, a], bg) => c.map((v, i) => a * v + (1 - a) * bg[i]);
      const field = document.getElementById("vidStart");
      const under = over(rgba(getComputedStyle(field).backgroundColor), over(rgba(getComputedStyle(field.closest(".card")).backgroundColor), ground));
      const hint = ratio(rgb(getComputedStyle(field, "::placeholder").color), under);
      return { ground: lum(ground), ink: lum(ink), body: ratio(ink, ground), small: ratio(muted, ground), go: ratio(rgb(go.color), rgb(go.backgroundColor)), hint, theme: meta?.content };
    });
    if (colorScheme === "light") {
      assert.ok(c.ground > 0.75 && c.ink < 0.05, JSON.stringify(c));
      assert.equal(c.theme, "#e8eef8");
    } else {
      assert.ok(c.ground < 0.01 && c.ink > 0.85, JSON.stringify(c));
      assert.equal(c.theme, "#0b1220");
    }
    assert.ok(c.body >= 4.5 && c.small >= 4.5 && c.go >= 4.5, JSON.stringify(c));   // the main button reads in both
    assert.ok(c.hint >= 4.5, JSON.stringify(c));   // and so does a text field's hint
    // the footer on a computer: as wide as the cards, centred, .85rem under a thin rule, its text and links at least 4.5:1
    await page.setViewportSize({ width: 1280, height: 800 });
    const f = await page.evaluate(() => {
      const rgb = (s) => s.match(/[\d.]+/g).slice(0, 3).map(Number);
      const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
      const ground = rgb(getComputedStyle(document.documentElement).backgroundColor);
      const foot = document.querySelector("footer"), s = getComputedStyle(foot), fr = foot.getBoundingClientRect(), cr = document.getElementById("pane-image").getBoundingClientRect();
      return { size: s.fontSize, align: s.textAlign, rule: s.borderTopWidth, x: Math.round(fr.left - cr.left), w: Math.round(fr.width - cr.width),
        text: ratio(rgb(s.color), ground), link: ratio(rgb(getComputedStyle(foot.querySelector("a")).color), ground) };
    });
    assert.deepEqual([f.size, f.align, f.rule, f.x, f.w], ["13.6px", "center", "1px", 0, 0], JSON.stringify(f));
    assert.ok(f.text >= 4.5 && f.link >= 4.5, JSON.stringify(f));
    await page.setViewportSize({ width: 390, height: 844 });
    const ph = await page.evaluate(() => { const s = getComputedStyle(document.querySelector("footer")); return [s.fontSize, s.textAlign, s.borderTopWidth, s.paddingLeft]; });
    assert.deepEqual(ph, ["12.48px", "start", "0px", "6px"]);   // the phone's footer as before
    assert.deepEqual(errors, []);
    await context.close();
  }
});

// ---------- 試算表 ----------

function makeBook() {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["姓名", "金額"], ["王小明", 1200]]), "一月");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["姓名", "金額"], ["李大華", 35.5]]), "二月");
  return Buffer.from(XLSX.write(wb, { bookType: "xlsx", type: "buffer" }));
}
const sheetRows = (bytes, name, i = 0) => {
  const wb = XLSX.read(bytes, { type: "buffer" });
  return { names: wb.SheetNames, rows: XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[i]], { header: 1 }) };
};

test("sheets: a Chinese CSV becomes an xlsx; leading zeros kept when asked", { skip: noSheet }, async () => {
  const { page, context, errors, outside, sheetHits } = await open();
  await page.click("#tab-sheet");
  const csv = Buffer.from("姓名,電話\n王小明,0912345678\n");
  await page.setInputFiles("#shtFiles", [{ name: "名單.csv", mimeType: "text/csv", buffer: csv }]);
  await page.waitForFunction(() => /1 張工作表/.test(document.getElementById("shtWhichHint").textContent));
  await page.check("#shtRaw");
  await page.waitForFunction(() => /1 張工作表/.test(document.getElementById("shtWhichHint").textContent));
  await page.click("#shtGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("shtStatus").textContent));
  assert.deepEqual(await resultNames(page, "shtResults"), ["名單.xlsx"]);
  assert.deepEqual(sheetRows(Buffer.from(await resultBytes(page, "shtResults")), "x").rows, [["姓名", "電話"], ["王小明", "0912345678"]]);
  assert.equal(sheetHits(), 1);   // downloaded once, then kept
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("sheets: one sheet of a workbook, or every sheet to its own CSV with a BOM", { skip: noSheet }, async () => {
  const { page, context, errors, outside } = await open();
  await page.click("#tab-sheet");
  await page.setInputFiles("#shtFiles", [{ name: "帳.xlsx", mimeType: "application/octet-stream", buffer: makeBook() }]);
  await page.waitForFunction(() => document.querySelectorAll("#shtWhich option").length === 3);
  assert.deepEqual(await page.$$eval("#shtWhich option", (o) => o.map((x) => x.textContent)), ["全部", "一月", "二月"]);
  await page.selectOption("#shtFmt", "csv");
  await page.selectOption("#shtWhich", "sheet:二月");
  await page.click("#shtGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("shtStatus").textContent));
  assert.deepEqual(await resultNames(page, "shtResults"), ["帳-二月.csv"]);
  const one = await resultBytes(page, "shtResults");
  assert.deepEqual([...one.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
  assert.equal(Buffer.from(one.subarray(3)).toString(), "姓名,金額\n李大華,35.5");
  await page.selectOption("#shtWhich", "all");
  await page.click("#shtGo");
  await page.waitForFunction(() => document.querySelectorAll("#shtResults li").length === 2);
  assert.deepEqual(await resultNames(page, "shtResults"), ["帳-一月.csv", "帳-二月.csv"]);
  assert.equal(await page.isVisible("#shtAll button"), true);   // zip for several
  await page.selectOption("#shtFmt", "ods");
  await page.click("#shtGo");
  await page.waitForFunction(() => /帳\.ods/.test(document.getElementById("shtResults").textContent));
  assert.deepEqual(sheetRows(Buffer.from(await resultBytes(page, "shtResults")), "x").names, ["一月", "二月"]);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  await context.close();
});

test("sheets: several files at once, a bad one fails on its own line", { skip: noSheet }, async () => {
  const { page, context, errors } = await open();
  await page.click("#tab-sheet");
  await page.setInputFiles("#shtFiles", [
    { name: "a.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify([{ 品項: "茶", 價格: 30 }])) },
    { name: "b.json", mimeType: "application/json", buffer: Buffer.from("{not json") },
    { name: "c.tsv", mimeType: "text/tab-separated-values", buffer: Buffer.from("x\ty\n1\t2\n") },
  ]);
  assert.deepEqual(await page.$$eval("#shtWhich option", (o) => o.map((x) => x.value)), ["all", "first"]);
  await page.click("#shtGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("shtStatus").textContent));
  assert.match(await page.textContent("#shtStatus"), /完成 2 個檔案，1 個失敗/);
  assert.deepEqual(await page.$$eval("#shtResults li:not(.bad) .n", (els) => els.map((e) => e.textContent)), ["a.xlsx", "c.xlsx"]);
  assert.match(await page.textContent("#shtResults li.bad"), /JSON/);
  assert.deepEqual(sheetRows(Buffer.from(await resultBytes(page, "shtResults", 0)), "x").rows, [["品項", "價格"], ["茶", 30]]);
  assert.deepEqual(errors, []);
  await context.close();
});

test("sheets: reading the one file picked doesn't wipe a running batch's 轉換中 off the status line", { skip: noSheet }, async () => {
  const { page, context, errors } = await open();
  const held = await hold(page, "xlsx.full.min.js");
  await page.click("#tab-sheet");
  await page.setInputFiles("#shtFiles", [{ name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("x,y\n1,2\n") }]);   // starts reading it (waits for SheetJS)
  await held.asked;
  await page.click("#shtGo");                          // the batch waits for the same download
  await page.evaluate(() => {
    window.shown = [];
    new MutationObserver(() => window.shown.push(document.getElementById("shtStatus").textContent))
      .observe(document.getElementById("shtStatus"), { childList: true, subtree: true, characterData: true });
  });
  held.release();
  await page.waitForFunction(() => /完成/.test(document.getElementById("shtStatus").textContent));
  const shown = await page.evaluate(() => window.shown);
  const from = shown.findIndex((t) => /轉換中/.test(t));
  assert.ok(from >= 0, JSON.stringify(shown));
  assert.deepEqual(shown.slice(from).filter((t) => !/轉換中|完成/.test(t)), [], JSON.stringify(shown));
  assert.deepEqual(errors, []);
  await context.close();
});

test("sheets: a read error about the one file picked goes away once that file is removed", { skip: noSheet }, async () => {
  const { page, context, errors } = await open();
  await page.click("#tab-sheet");
  await page.setInputFiles("#shtFiles", [{ name: "b.json", mimeType: "application/json", buffer: Buffer.from("{not json") }]);
  await page.waitForFunction(() => document.getElementById("shtStatus").classList.contains("err"));
  await page.click("#shtPicked button[aria-label^='移除']");
  assert.equal(await page.textContent("#shtStatus"), "");
  assert.deepEqual(errors, []);
  await context.close();
});

// What runs past its card or off the page, or is squeezed to a sliver (a word a character to a line), read in the page.
// A phone zoomed to 150 % / 200 % is the same page at 2/3 / 1/2 the width in CSS px (390 -> 260 / 195).
const OVERFLOW = () => {
  const out = [], vw = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > vw + 1) out.push(`page ${document.documentElement.scrollWidth} px wide in ${vw}`);
  const name = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\s+/).join(".") : "") + ` "${e.textContent.trim().slice(0, 12)}"`;
  for (const e of document.querySelectorAll(".wrap *")) {
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || e.closest("[hidden], option, svg")) continue;
    const box = e.parentElement.closest(".card, .tabs, header");
    if (box) {
      const b = box.getBoundingClientRect();
      if (r.right > b.right + 1 || r.left < b.left - 1) out.push(`${name(e)} ${Math.round(r.left)}–${Math.round(r.right)} outside ${Math.round(b.left)}–${Math.round(b.right)}`);
    }
    if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "visible" && e.children.length === 0) out.push(`${name(e)} text runs out: ${e.scrollWidth} in ${e.clientWidth}`);
    const text = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join("");
    if (text.length >= 2 && r.width < parseFloat(getComputedStyle(e).fontSize) * 1.2) out.push(`${name(e)} squeezed to ${Math.round(r.width)} px`);   // under a character wide: a word a character to a line
  }
  return out;
};

test("look: zoomed to 150 % and 200 % on a phone (260 / 195 px), tabs, options, picked files and results stay inside their cards", async () => {
  const { page, context, errors } = await open({ viewport: { width: 390, height: 844 } });
  await page.setInputFiles("#imgFiles", [fixture("photo.png"), fixture("photo.jpg")]);
  await page.click("#imgGo");
  await page.waitForFunction(() => /完成/.test(document.getElementById("imgStatus").textContent));
  await page.click("#tab-pdf");
  await page.setInputFiles("#i2pFiles", [fixture("photo.png"), fixture("photo.jpg")]);
  const bad = [];
  for (const width of [260, 195]) {
    await page.setViewportSize({ width, height: Math.round(width * 844 / 390) });
    for (const tab of ["image", "video", "pdf", "sheet"]) {
      await page.click(`#tab-${tab}`);
      for (const b of await page.evaluate(OVERFLOW)) bad.push(`${tab} at ${width} px: ${b}`);
    }
  }
  assert.deepEqual(bad, [], bad.join("\n"));
  assert.deepEqual(errors, []);
  await context.close();
});
