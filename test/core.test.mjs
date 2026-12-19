// The pure helpers in core.js, in node (no browser needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { inflateRawSync } from "node:zlib";

const require = createRequire(import.meta.url);
const FC = require("../core.js");
const PDFLib = require("pdf-lib");

test("names", () => {
  assert.equal(FC.ext("a/b/IMG_1.HEIC"), "heic");
  assert.equal(FC.ext("noext"), "");
  assert.equal(FC.outName("IMG_1.HEIC", "jpg"), "IMG_1.jpg");
  assert.equal(FC.outName("報告.final.pdf", "png", "-p3"), "報告.final-p3.png");
  assert.equal(FC.outName(".hidden", "png"), ".hidden.png");
  assert.deepEqual(FC.uniqueNames(["a.jpg", "b.jpg", "A.jpg", "a.jpg"]), ["a.jpg", "b.jpg", "A (2).jpg", "a (3).jpg"]);
  assert.equal(FC.formatBytes(500), "500 B");
  assert.equal(FC.formatBytes(1536), "1.5 KB");
  assert.equal(FC.formatBytes(31 * 1048576), "31 MB");
});

test("heic and pdf detection", () => {
  const ftyp = (b) => new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, ...[...b].map((c) => c.charCodeAt(0))]);
  assert.equal(FC.isHeic("x.bin", "", ftyp("heic")), true);
  assert.equal(FC.isHeic("x.bin", "", ftyp("mif1")), true);
  assert.equal(FC.isHeic("x.bin", "", ftyp("isom")), false);   // an mp4
  assert.equal(FC.isHeic("x.HEIF", "", null), true);
  assert.equal(FC.isHeic("x.jpg", "image/heic", null), true);
  assert.equal(FC.isPdf("x", "", new Uint8Array([0x25, 0x50, 0x44, 0x46])), true);
  assert.equal(FC.isPdf("x.png", "image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47])), false);
});

test("fitSize only shrinks", () => {
  assert.deepEqual(FC.fitSize(4000, 3000, 1920, 0), { w: 1920, h: 1440, scaled: true });
  assert.deepEqual(FC.fitSize(800, 600, 1920, 0), { w: 800, h: 600, scaled: false });
  const big = FC.fitSize(8000, 6000, 0, 16777216);
  assert.ok(big.scaled && big.w * big.h <= 16777216 + 8000);
});

test("parsePageRange", () => {
  assert.deepEqual(FC.parsePageRange("", 3), [1, 2, 3]);
  assert.deepEqual(FC.parsePageRange("全部", 2), [1, 2]);
  assert.deepEqual(FC.parsePageRange("1-3, 5", 9), [1, 2, 3, 5]);
  assert.deepEqual(FC.parsePageRange("８-", 9), [8, 9]);
  assert.deepEqual(FC.parsePageRange("2，2、1", 3), [2, 1]);
  assert.deepEqual(FC.parsePageRange("2-99", 4), [2, 3, 4]);
  assert.equal(FC.parsePageRange("0", 3), null);
  assert.equal(FC.parsePageRange("5", 3), null);
  assert.equal(FC.parsePageRange("3-1", 3), null);
  assert.equal(FC.parsePageRange("abc", 3), null);
});

test("parseTime", () => {
  assert.equal(FC.parseTime(""), undefined);
  assert.equal(FC.parseTime("  "), undefined);
  assert.equal(FC.parseTime("90"), 90);
  assert.equal(FC.parseTime("2.5"), 2.5);
  assert.equal(FC.parseTime("1:05"), 65);
  assert.equal(FC.parseTime("１：０５"), 65);
  assert.equal(FC.parseTime("1:02:03.5"), 3723.5);
  assert.equal(FC.parseTime("1:75"), null);
  assert.equal(FC.parseTime("abc"), null);
  assert.equal(FC.parseTime("-3"), null);
});

test("videoArgs", () => {
  assert.deepEqual(FC.videoArgs({ input: "/in/input.mov", output: "output.mp4", format: "mp4", height: 720 }),
    ["-i", "/in/input.mov", "-vf", "scale=-2:'min(720,ih)'", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
     "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-y", "output.mp4"]);
  const trimmed = FC.videoArgs({ input: "i", output: "o.mp3", format: "mp3", start: 5, duration: 10 });
  assert.deepEqual(trimmed, ["-ss", "5", "-i", "i", "-t", "10", "-vn", "-c:a", "libmp3lame", "-q:a", "2", "-y", "o.mp3"]);
  const gif = FC.videoArgs({ input: "i", output: "o.gif", format: "gif", gifWidth: 320, gifFps: 5 });
  assert.ok(gif.includes("-an") && gif.some((a) => a.startsWith("fps=5,scale='min(320,iw)'")));
  assert.ok(FC.videoArgs({ input: "i", output: "o.webm", format: "webm" }).includes("libvpx"));
  assert.throws(() => FC.videoArgs({ input: "i", output: "o", format: "avi" }));
  assert.equal(FC.ffmpegInputName("我的 影片.MOV"), "input.mov");
  assert.equal(FC.ffmpegInputName("noext"), "input");
  assert.equal(FC.parseDuration("  Duration: 00:01:02.50, start: 0.000000, bitrate: 1 kb/s"), 62.5);
  assert.equal(FC.parseDuration("Duration: N/A"), null);
  assert.equal(FC.progressRatio(5e6, 10), 0.5);
  assert.equal(FC.progressRatio(20e6, 10), 1);
  assert.equal(FC.progressRatio(5e6, null), null);
});

// Reads a store-or-deflate zip with node's zlib so the test doesn't trust our own reader.
function readZip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = buf.length - 22;
  assert.equal(dv.getUint32(eocd, true), 0x06054b50);
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = [];
  for (let i = 0; i < count; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50);
    const method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true), size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    assert.equal(dv.getUint32(off, true), 0x04034b50);
    const lnl = dv.getUint16(off + 26, true), lel = dv.getUint16(off + 28, true);
    let data = buf.subarray(off + 30 + lnl + lel, off + 30 + lnl + lel + size);
    if (method === 8) data = inflateRawSync(data);
    assert.equal(FC.crc32(data), crc);
    out.push({ name, data: Buffer.from(data).toString() });
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return out;
}

test("makeZip", () => {
  assert.equal(FC.crc32(new TextEncoder().encode("123456789")), 0xCBF43926);
  const zip = FC.makeZip([
    { name: "a.txt", data: new TextEncoder().encode("hello") },
    { name: "照片-p1.jpg", data: new TextEncoder().encode("") },
  ], new Date(2026, 11, 19, 10, 30, 0));
  assert.deepEqual(readZip(zip), [{ name: "a.txt", data: "hello" }, { name: "照片-p1.jpg", data: "" }]);
});

test("imagesToPdf and mergePdfs", async () => {
  // A 1x1 PNG.
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const fit = await FC.imagesToPdf(PDFLib, [{ bytes: png, kind: "png", width: 200, height: 100 }], "fit");
  const doc = await PDFLib.PDFDocument.load(fit);
  const [w, h] = [doc.getPage(0).getWidth(), doc.getPage(0).getHeight()];
  assert.ok(Math.abs(w - FC.A4[1]) < 0.01 && Math.abs(h - FC.A4[1] / 2) < 0.01);

  const a4 = await FC.imagesToPdf(PDFLib, [
    { bytes: png, kind: "png", width: 100, height: 200 },
    { bytes: png, kind: "png", width: 300, height: 100 },
  ], "a4");
  const d2 = await PDFLib.PDFDocument.load(a4);
  assert.equal(d2.getPageCount(), 2);
  assert.ok(Math.abs(d2.getPage(0).getWidth() - FC.A4[0]) < 0.01);   // portrait
  assert.ok(Math.abs(d2.getPage(1).getWidth() - FC.A4[1]) < 0.01);   // turned to landscape

  const merged = await FC.mergePdfs(PDFLib, [fit, a4]);
  assert.equal(merged.pages, 3);
  assert.equal((await PDFLib.PDFDocument.load(merged.bytes)).getPageCount(), 3);

  await assert.rejects(FC.mergePdfs(PDFLib, [fit, new TextEncoder().encode("not a pdf")]), (e) => e.index === 1 && e.message === "unreadable");
});
