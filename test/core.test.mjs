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
  assert.ok(big.scaled && big.w * big.h <= 16777216);
});

test("fitSize never goes over the pixel cap, not even by rounding (iOS refuses a bigger canvas)", () => {
  const M = 16777216;
  // iPhone 15/16 photos (24 MP 5712×4284, 48 MP 8064×6048) used to come out at 4730×3547 = 16,777,310
  for (const [w, h] of [[5712, 4284], [8064, 6048], [4284, 5712], [9248, 6936]]) {
    const s = FC.fitSize(w, h, 0, M);
    assert.ok(s.scaled && s.w * s.h <= M, `${w}×${h} -> ${s.w}×${s.h}`);
    assert.ok(s.w * s.h > M * 0.999, `${w}×${h} shrinks only as much as needed`);
  }
  for (let w = 4100; w < 9000; w += 37) for (let h = 3000; h < w; h += 53) {
    const s = FC.fitSize(w, h, 0, M);
    assert.ok(s.w * s.h <= M, `${w}×${h} -> ${s.w}×${s.h}`);
  }
  assert.deepEqual(FC.fitSize(4096, 4096, 0, M), { w: 4096, h: 4096, scaled: false });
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
  // The short side: the height of a landscape clip, the width of a portrait one
  const scale720 = "scale='if(gt(iw,ih),-2,trunc(min(720,iw)/2)*2)':'if(gt(iw,ih),trunc(min(720,ih)/2)*2,-2)'";
  assert.deepEqual(FC.videoArgs({ input: "/in/input.mov", output: "output.mp4", format: "mp4", height: 720 }),
    ["-i", "/in/input.mov", "-vf", scale720, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
     "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-y", "output.mp4"]);
  // Original size too: an odd width or height is rounded down to even, which x264 needs
  assert.deepEqual(FC.videoArgs({ input: "i", output: "o.mp4", format: "mp4", height: 0 }).slice(2, 4), ["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]);
  assert.ok(FC.videoArgs({ input: "i", output: "o.webm", format: "webm", height: 720 }).includes(scale720));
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

// ---------- spreadsheets: needs SheetJS; CI downloads it (SHEETJS_FILE), locally point SHEETJS_FILE at a copy ----------
import fs from "node:fs";
import crypto from "node:crypto";
const SHEETJS_FILE = process.env.SHEETJS_FILE;
const XLSX = SHEETJS_FILE && fs.existsSync(SHEETJS_FILE) ? require(SHEETJS_FILE) : null;
const skip = XLSX ? false : "SHEETJS_FILE not set";

test("app.js pins the SheetJS file it loads by its SHA-384", { skip: !process.env.CI && skip }, () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const pinned = /SHEETJS_SHA384 = "([^"]*)"/.exec(app)[1];
  const actual = crypto.createHash("sha384").update(fs.readFileSync(SHEETJS_FILE)).digest("base64");
  assert.equal(pinned, actual);
});

test("decodeText: BOM, UTF-8, else Big5", () => {
  assert.deepEqual(FC.decodeText(new Uint8Array([0xEF, 0xBB, 0xBF, 0xE4, 0xB8, 0xAD])), { text: "中", encoding: "UTF-8" });
  assert.deepEqual(FC.decodeText(new TextEncoder().encode("王小明")), { text: "王小明", encoding: "UTF-8" });
  assert.deepEqual(FC.decodeText(new Uint8Array([0xA4, 0xFD, 0xA4, 0x70, 0xA9, 0xFA])), { text: "王小明", encoding: "Big5" });
});

test("spreadsheets: read CSV / JSON, write every format, Chinese survives", { skip }, () => {
  const rows = (wb, i = 0) => XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[i]], { header: 1 });
  const csv = new TextEncoder().encode("姓名,電話,金額\n王小明,0912345678,1200\n");
  assert.deepEqual(rows(FC.readWorkbook(XLSX, csv, "a.csv").wb), [["姓名", "電話", "金額"], ["王小明", 912345678, 1200]]);
  assert.deepEqual(rows(FC.readWorkbook(XLSX, csv, "a.csv", { raw: true }).wb)[1], ["王小明", "0912345678", "1200"]);
  const big5 = FC.readWorkbook(XLSX, new Uint8Array([0xA4, 0xFD, 0xA4, 0x70, 0xA9, 0xFA, 0x2C, 0x31, 0x0A]), "b.csv");
  assert.equal(big5.encoding, "Big5");
  assert.deepEqual(rows(big5.wb), [["王小明", 1]]);
  const tsv = FC.readWorkbook(XLSX, new TextEncoder().encode("a\tb,c\n1\t2\n"), "t.tsv").wb;
  assert.deepEqual(rows(tsv), [["a", "b,c"], [1, 2]]);
  const j = FC.readWorkbook(XLSX, new TextEncoder().encode(JSON.stringify({ 甲: [{ x: 1, y: "中" }], 乙: [[1, 2]] })), "d.json").wb;
  assert.deepEqual(j.SheetNames, ["甲", "乙"]);
  assert.throws(() => FC.readWorkbook(XLSX, new TextEncoder().encode("{oops"), "d.json"), /json-parse/);
  assert.throws(() => FC.readWorkbook(XLSX, new TextEncoder().encode("42"), "d.json"), /json-shape/);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["姓名", "金額"], ["王小明", 1200]]), "一月");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["姓名", "金額"], ["李大華", 35.5]]), "二月<上>");
  for (const fmt of Object.keys(FC.SHEET_OUT)) {
    const outs = FC.writeSheets(XLSX, wb, fmt, "all", "帳", {});
    const multi = !!FC.SHEET_OUT[fmt].multi;
    assert.deepEqual(outs.map((o) => o.name), multi ? [`帳.${fmt}`] : [`帳-一月.${fmt}`, `帳-二月_上_.${fmt}`], fmt);
    const back = FC.readWorkbook(XLSX, outs[0].data, outs[0].name).wb;
    assert.deepEqual(rows(back), [["姓名", "金額"], ["王小明", 1200]], fmt);
    if (multi) assert.equal(back.SheetNames.length, 2, fmt);
  }
  const csvOut = FC.writeSheets(XLSX, wb, "csv", "二月<上>", "帳", {});
  assert.deepEqual(csvOut.map((o) => o.name), ["帳-二月_上_.csv"]);
  assert.deepEqual([...csvOut[0].data.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
  assert.notEqual(FC.writeSheets(XLSX, wb, "csv", "一月", "帳", { bom: false })[0].data[0], 0xEF);
  const one = FC.writeSheets(XLSX, wb, "xlsx", "一月", "帳", {});
  assert.equal(one[0].sheets, 1);
  assert.deepEqual(FC.readWorkbook(XLSX, one[0].data, "x.xlsx").wb.SheetNames, ["一月"]);
  assert.throws(() => FC.writeSheets(XLSX, wb, "csv", "沒有這張", "帳", {}), /no-sheet/);
});

test("spreadsheets: dates and other number formats survive CSV / Excel -> xlsx, and JSON gives a date as its text", { skip }, () => {
  const cell = (wb, ref) => wb.Sheets[wb.SheetNames[0]][ref];
  // A CSV date is stored as a number (46378 = 2026/12/22) with a date format; without the format the xlsx shows 46378
  const csv = FC.readWorkbook(XLSX, new TextEncoder().encode("日期,金額\n2026/12/22,1200\n"), "a.csv").wb;
  const fromCsv = FC.readWorkbook(XLSX, FC.writeSheets(XLSX, csv, "xlsx", "all", "a", {})[0].data, "a.xlsx").wb;
  assert.equal(cell(fromCsv, "A2").v, 46378);
  assert.ok(XLSX.SSF.is_date(cell(fromCsv, "A2").z), "the date keeps a date format: " + cell(fromCsv, "A2").z);
  // An Excel file's own formats carry over to the new file
  const src = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(src, XLSX.utils.aoa_to_sheet([["日期", "金額"], [{ t: "n", v: 46378, z: "yyyy/m/d" }, { t: "n", v: 1200, z: "#,##0" }]]), "帳");
  const xl = FC.readWorkbook(XLSX, new Uint8Array(XLSX.write(src, { bookType: "xlsx", type: "array" })), "old.xlsx").wb;
  const back = FC.readWorkbook(XLSX, FC.writeSheets(XLSX, xl, "xlsx", "all", "old", {})[0].data, "new.xlsx").wb;
  assert.equal(cell(back, "A2").w, "2026/12/22");
  assert.equal(cell(back, "B2").w, "1,200");
  // JSON: the date as shown, numbers still numbers
  const json = JSON.parse(new TextDecoder().decode(FC.writeSheets(XLSX, xl, "json", "all", "old", {})[0].data));
  assert.deepEqual(json, [{ 日期: "2026/12/22", 金額: 1200 }]);
  const csvJson = JSON.parse(new TextDecoder().decode(FC.writeSheets(XLSX, csv, "json", "all", "a", {})[0].data));
  assert.equal(typeof csvJson[0]["日期"], "string");
  assert.equal(csvJson[0]["金額"], 1200);
});

test("imageSize reads a picture's size from its header, without decoding it", () => {
  const fs = require("node:fs"), path = require("node:path");
  const fixture = (n) => new Uint8Array(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures", n)));
  assert.deepEqual(FC.imageSize(fixture("photo.jpg")), { w: 64, h: 48 });
  assert.deepEqual(FC.imageSize(fixture("photo.png")), { w: 64, h: 48 });
  const bytes = (...parts) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
  const pad = (n) => new Array(n).fill(0);
  assert.deepEqual(FC.imageSize(bytes("GIF89a", [0xd2, 0x04, 0x37, 0x02], pad(20))), { w: 1234, h: 567 });
  // JPEG: an EXIF segment (skipped by its length) and a fill byte before a progressive SOF2
  const app1 = [0xff, 0xe1, 0x00, 0x08, ...pad(6)];
  assert.deepEqual(FC.imageSize(bytes([0xff, 0xd8], app1, [0xff, 0xff, 0xc2, 0x00, 0x11, 0x08, 0x2b, 0x5c, 0x4e, 0x20], pad(20))), { w: 20000, h: 11100 });
  assert.equal(FC.imageSize(bytes([0xff, 0xd8], app1, [0xff, 0xda, 0x00, 0x08], pad(20))), null);   // picture data before any size
  // WebP: extended (VP8X), lossless (VP8L) and lossy (VP8 ) headers of a 1234 × 567 picture
  const riff = (kind, body) => bytes("RIFF", pad(4), "WEBP", kind, pad(4), body, pad(10));
  assert.deepEqual(FC.imageSize(riff("VP8X", [0x10, 0, 0, 0, 0xd1, 0x04, 0x00, 0x36, 0x02, 0x00])), { w: 1234, h: 567 });
  assert.deepEqual(FC.imageSize(riff("VP8L", [0x2f, 0xd1, 0x84, 0x8d, 0x00])), { w: 1234, h: 567 });
  assert.deepEqual(FC.imageSize(riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0xd2, 0x04, 0x37, 0x02])), { w: 1234, h: 567 });
  assert.equal(FC.imageSize(bytes("not a picture at all, just text")), null);
  assert.equal(FC.imageSize(null), null);
});
