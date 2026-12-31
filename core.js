// Pure helpers shared by the page (window.FC) and the node tests (require). No DOM here.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FC = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---------- names and sizes ----------

  function ext(name) {
    var m = /\.([^./\\]+)$/.exec(name || "");
    return m ? m[1].toLowerCase() : "";
  }

  function baseName(name) {
    var n = String(name || "").replace(/^.*[\\/]/, "");
    var stem = n.replace(/\.[^.]+$/, "");
    return stem || n || "檔案";
  }

  // "IMG_1.HEIC" + "jpg" -> "IMG_1.jpg"; suffix goes before the extension ("doc-p3.png").
  function outName(name, newExt, suffix) {
    return baseName(name) + (suffix || "") + "." + newExt;
  }

  // Same name twice in one batch gets " (2)", " (3)" so downloads and zip entries don't collide.
  function uniqueNames(names) {
    var seen = {};
    return names.map(function (n) {
      var key = n.toLowerCase();
      if (!seen[key]) { seen[key] = 1; return n; }
      var m = /^(.*?)(\.[^.]*)?$/.exec(n);
      var i = ++seen[key], cand;
      do { cand = m[1] + " (" + i + ")" + (m[2] || ""); i++; } while (seen[cand.toLowerCase()]);
      seen[cand.toLowerCase()] = 1;
      return cand;
    });
  }

  function formatBytes(n) {
    if (!(n >= 0)) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + " MB";
    return (n / 1073741824).toFixed(1) + " GB";
  }

  // ---------- file kinds ----------

  var HEIF_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1", "avci"];

  // head: the first bytes of the file (Uint8Array, 12+ bytes), optional.
  function isHeic(name, type, head) {
    if (/^image\/hei[cf]/.test(type || "")) return true;
    if (head && head.length >= 12 &&
        head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) {   // "ftyp"
      var brand = String.fromCharCode(head[8], head[9], head[10], head[11]);
      if (HEIF_BRANDS.indexOf(brand) >= 0) return true;
    }
    var e = ext(name);
    return e === "heic" || e === "heif";
  }

  function isPdf(name, type, head) {
    if (type === "application/pdf") return true;
    if (head && head.length >= 4 && head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) return true; // %PDF
    return ext(name) === "pdf";
  }

  // ---------- sizes ----------

  // Scale (w, h) down so the long side is at most maxSide and the area at most maxPixels; never up.
  function fitSize(w, h, maxSide, maxPixels) {
    var s = 1;
    if (maxSide > 0 && Math.max(w, h) > maxSide) s = maxSide / Math.max(w, h);
    if (maxPixels > 0 && w * h * s * s > maxPixels) s = Math.sqrt(maxPixels / (w * h));
    var W = Math.max(1, Math.round(w * s)), H = Math.max(1, Math.round(h * s));
    // Rounding up can land a few pixels over the cap (5712×4284 -> 4730×3547 = 16,777,310), and iOS then refuses the canvas
    if (maxPixels > 0 && W * H > maxPixels) { W = Math.max(1, Math.floor(w * s)); H = Math.max(1, Math.floor(h * s)); }
    return { w: W, h: H, scaled: s < 1 };
  }

  // The pixel size a JPEG / PNG / GIF / WebP header gives, read without decoding the picture: { w, h }, or null when
  // the bytes are none of those or the size isn't in them (a JPEG's comes after its EXIF, so pass the first 256 KB or so).
  // Before EXIF rotation: only the area is meant to be used.
  function imageSize(b) {
    if (!b || b.length < 26) return null;
    var be16 = function (i) { return b[i] << 8 | b[i + 1]; }, le16 = function (i) { return b[i] | b[i + 1] << 8; };
    var be32 = function (i) { return (b[i] << 24 >>> 0) + (b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]); };
    var str = function (i, n) { return String.fromCharCode.apply(null, Array.prototype.slice.call(b, i, i + n)); };
    if (b[0] === 0x89 && str(1, 3) === "PNG" && str(12, 4) === "IHDR") return { w: be32(16), h: be32(20) };
    if (str(0, 4) === "GIF8") return { w: le16(6), h: le16(8) };
    if (str(0, 4) === "RIFF" && str(8, 4) === "WEBP") {
      var kind = str(12, 4);
      if (kind === "VP8X" && b.length >= 30) return { w: (b[24] | b[25] << 8 | b[26] << 16) + 1, h: (b[27] | b[28] << 8 | b[29] << 16) + 1 };
      if (kind === "VP8L" && b[20] === 0x2f) return { w: (b[21] | (b[22] & 0x3f) << 8) + 1, h: ((b[22] >> 6) | b[23] << 2 | (b[24] & 0x0f) << 10) + 1 };
      if (kind === "VP8 " && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
      return null;
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      for (var i = 2; i + 9 < b.length;) {
        if (b[i] !== 0xff) return null;
        var m = b[i + 1];
        if (m === 0xff) { i++; continue; }                                   // fill byte
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }   // markers without a length
        if (m === 0xd9 || m === 0xda) return null;                         // end, or the picture data started: no size before it
        // SOF0-15 (not DHT C4, JPG C8, DAC CC): precision, then height and width
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: be16(i + 7), h: be16(i + 5) };
        i += 2 + be16(i + 2);
      }
    }
    return null;
  }

  // ---------- parsing what people type ----------

  // "" -> all pages; "1-3, 5" -> [1,2,3,5]; "3-" -> 3..total. Returns null when it doesn't make sense.
  function parsePageRange(text, total) {
    var t = String(text || "").replace(/[\uFF10-\uFF19]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[，、]/g, ",").replace(/[－～~—]/g, "-").replace(/\s+/g, "");
    var out = [], seen = {};
    function add(p) { if (!seen[p]) { seen[p] = 1; out.push(p); } }
    if (!t || t === "全部") { for (var i = 1; i <= total; i++) add(i); return out; }
    var parts = t.split(",");
    for (var j = 0; j < parts.length; j++) {
      var p = parts[j];
      if (!p) continue;
      var m = /^(\d+)(?:-(\d*))?$/.exec(p);
      if (!m) return null;
      var a = +m[1], b = m[2] === undefined ? a : (m[2] === "" ? total : +m[2]);
      if (a < 1 || b < a || a > total) return null;
      if (b > total) b = total;
      for (var k = a; k <= b; k++) add(k);
    }
    return out.length ? out : null;
  }

  // "90", "1:30", "1:02:03.5" -> seconds; "" -> undefined; nonsense -> null.
  function parseTime(text) {
    var t = String(text == null ? "" : text).trim().replace(/：/g, ":").replace(/[\uFF10-\uFF19]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
    if (!t) return undefined;
    if (!/^\d+(\.\d+)?$|^\d+:[0-5]?\d(\.\d+)?$|^\d+:[0-5]?\d:[0-5]?\d(\.\d+)?$/.test(t)) return null;
    var s = 0;
    t.split(":").forEach(function (x) { s = s * 60 + parseFloat(x); });
    return s;
  }

  // ---------- ffmpeg ----------

  var VIDEO_OUT = { mp4: "video/mp4", webm: "video/webm", gif: "image/gif", mp3: "audio/mpeg" };

  // opts: { input, output, format: mp4|webm|gif|mp3, height: 0|1080|720|480, start, duration, gifWidth, gifFps }
  function videoArgs(opts) {
    var a = [];
    if (opts.start > 0) a.push("-ss", String(opts.start));
    a.push("-i", opts.input);
    if (opts.duration > 0) a.push("-t", String(opts.duration));
    // 1080p / 720p / 480p is the short side, as a phone's video app means it: a portrait 1080×1920 at 720p is 720×1280, not 406×720.
    // The side is even (x264 with yuv420p needs that) and -2 works out the other one, even too; iw / ih are after the clip's rotation
    var h = opts.height > 0 ? opts.height : 0, side = function (d) { return "trunc(min(" + h + "," + d + ")/2)*2"; };
    var scale = h ? "scale='if(gt(iw,ih),-2," + side("iw") + ")':'if(gt(iw,ih)," + side("ih") + ",-2)'" : "";
    switch (opts.format) {
      case "mp4":
        // x264 with yuv420p needs an even width and height: a cropped clip of 161×121 fails otherwise
        a.push("-vf", scale || "scale=trunc(iw/2)*2:trunc(ih/2)*2");
        a.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
               "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart");
        break;
      case "webm":
        if (scale) a.push("-vf", scale);
        a.push("-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "1500k",
               "-c:a", "libopus", "-b:a", "96k");
        break;
      case "gif":
        var w = opts.gifWidth > 0 ? opts.gifWidth : 480, fps = opts.gifFps > 0 ? opts.gifFps : 10;
        a.push("-vf", "fps=" + fps + ",scale='min(" + w + ",iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer",
               "-an", "-loop", "0");
        break;
      case "mp3":
        a.push("-vn", "-c:a", "libmp3lame", "-q:a", "2");
        break;
      default:
        throw new Error("unknown format " + opts.format);
    }
    a.push("-y", opts.output);
    return a;
  }

  // Input name inside ffmpeg's in-memory file system: keep a safe extension so the demuxer can guess.
  function ffmpegInputName(name) {
    var e = ext(name).replace(/[^a-z0-9]/g, "");
    return "input" + (e ? "." + e : "");
  }

  // ffmpeg's progress for -t / -ss runs against the whole file, so turn its time (microseconds) into 0..1 ourselves.
  function progressRatio(timeUs, total) {
    if (!(total > 0) || !(timeUs >= 0)) return null;
    return Math.max(0, Math.min(1, timeUs / 1e6 / total));
  }

  // "Duration: 00:01:02.50," in ffmpeg's log -> 62.5
  function parseDuration(line) {
    var m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line || "");
    return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : null;
  }

  // ---------- zip (store only: images and PDFs are already compressed) ----------

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function utf8(s) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(s);
    return new Uint8Array(Buffer.from(s, "utf8"));
  }

  // entries: [{ name, data: Uint8Array }]; date: a Date for every entry (default now). Returns Uint8Array.
  function makeZip(entries, date) {
    var d = date || new Date();
    var dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
    var dosDate = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    var parts = [], central = [], offset = 0;
    entries.forEach(function (e) {
      var name = utf8(e.name), data = e.data, crc = crc32(data);
      var lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      var ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
      ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0, true);
      ch.setUint32(42, offset, true);
      parts.push(new Uint8Array(lh.buffer), name, data);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    });
    var cdSize = central.reduce(function (s, p) { return s + p.length; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    var all = parts.concat(central, [new Uint8Array(end.buffer)]);
    var out = new Uint8Array(offset + cdSize + 22), pos = 0;
    all.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }

  // ---------- PDF (pdf-lib passed in, so node tests can use the npm copy) ----------

  var A4 = [595.28, 841.89];

  // images: [{ bytes: Uint8Array, kind: "jpg"|"png", width, height }]; mode "fit" (page shaped like the image,
  // long side as long as A4's) or "a4" (A4, turned to match the image, image centered with a margin).
  function imagesToPdf(PDFLib, images, mode) {
    return PDFLib.PDFDocument.create().then(function (doc) {
      var chain = Promise.resolve();
      images.forEach(function (im) {
        chain = chain.then(function () {
          return im.kind === "png" ? doc.embedPng(im.bytes) : doc.embedJpg(im.bytes);
        }).then(function (img) {
          var land = im.width > im.height, pw, ph, x, y, w, h;
          if (mode === "a4") {
            pw = land ? A4[1] : A4[0]; ph = land ? A4[0] : A4[1];
            var margin = 24, s = Math.min((pw - 2 * margin) / im.width, (ph - 2 * margin) / im.height);
            w = im.width * s; h = im.height * s; x = (pw - w) / 2; y = (ph - h) / 2;
          } else {
            var k = A4[1] / Math.max(im.width, im.height);
            pw = w = im.width * k; ph = h = im.height * k; x = 0; y = 0;
          }
          doc.addPage([pw, ph]).drawImage(img, { x: x, y: y, width: w, height: h });
        });
      });
      return chain.then(function () { return doc.save(); });
    });
  }

  // list: [Uint8Array]; returns { bytes, pages }. A file that can't be read throws an Error with .index set.
  function mergePdfs(PDFLib, list) {
    return PDFLib.PDFDocument.create().then(function (out) {
      var chain = Promise.resolve(), pages = 0;
      list.forEach(function (bytes, i) {
        chain = chain.then(function () {
          return PDFLib.PDFDocument.load(bytes).catch(function (err) {
            var e = new Error(/encrypt/i.test(String(err && err.message)) ? "encrypted" : "unreadable");
            e.index = i; throw e;
          });
        }).then(function (src) {
          return out.copyPages(src, src.getPageIndices());
        }).then(function (copied) {
          copied.forEach(function (p) { out.addPage(p); });
          pages += copied.length;
        });
      });
      return chain.then(function () { return out.save(); }).then(function (b) { return { bytes: b, pages: pages }; });
    });
  }

  // ---------- spreadsheets (SheetJS passed in as XLSX) ----------

  // Output formats. multi: the format holds every sheet in one file; otherwise one file per sheet.
  var SHEET_OUT = {
    xlsx: { book: "xlsx", multi: true, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    xls: { book: "biff8", multi: true, mime: "application/vnd.ms-excel" },
    xlsb: { book: "xlsb", multi: true, mime: "application/vnd.ms-excel.sheet.binary.macroEnabled.12" },
    ods: { book: "ods", multi: true, mime: "application/vnd.oasis.opendocument.spreadsheet" },
    fods: { book: "fods", multi: true, mime: "application/vnd.oasis.opendocument.spreadsheet" },
    xml: { book: "xlml", multi: true, mime: "application/xml" },
    csv: { text: ",", mime: "text/csv" },
    tsv: { text: "\t", mime: "text/tab-separated-values" },
    json: { json: true, mime: "application/json" },
    html: { book: "html", mime: "text/html" },
    slk: { book: "sylk", mime: "text/plain" }
  };
  // DIF and DBF are read but not written: SheetJS writes Chinese text in them as question marks or mojibake.

  var TEXT_IN = ["csv", "tsv", "tab", "txt", "prn", "slk", "sylk"];

  // Bytes of a text file -> string. A BOM decides; otherwise UTF-8 if it is valid, else Big5 (CSV that Excel
  // saves on a Traditional Chinese Windows is Big5 / CP950).
  function decodeText(bytes) {
    var b = bytes;
    if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return { text: new TextDecoder("utf-8").decode(b.subarray(3)), encoding: "UTF-8" };
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return { text: new TextDecoder("utf-16le").decode(b.subarray(2)), encoding: "UTF-16" };
    if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return { text: new TextDecoder("utf-16be").decode(b.subarray(2)), encoding: "UTF-16" };
    try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(b), encoding: "UTF-8" }; } catch (e) {}
    try { return { text: new TextDecoder("big5", { fatal: false }).decode(b), encoding: "Big5" }; } catch (e) {}
    return { text: new TextDecoder("utf-8").decode(b), encoding: "UTF-8" };
  }

  // A JSON value -> workbook: an array of rows (objects or arrays) is one sheet; an object whose values are
  // arrays is one sheet per key.
  function jsonToWorkbook(XLSX, value) {
    var wb = XLSX.utils.book_new();
    function add(rows, name) {
      if (!Array.isArray(rows)) throw new Error("json-shape");
      var ws = rows.length && Array.isArray(rows[0]) ? XLSX.utils.aoa_to_sheet(rows) : XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, safeSheetName(name, wb.SheetNames));
    }
    if (Array.isArray(value)) add(value, "Sheet1");
    else if (value && typeof value === "object") Object.keys(value).forEach(function (k) { add(value[k], k); });
    else throw new Error("json-shape");
    if (!wb.SheetNames.length) throw new Error("json-shape");
    return wb;
  }

  function safeSheetName(name, taken) {
    var n = String(name || "Sheet").replace(/[\\\/?*\[\]:]/g, "_").slice(0, 31) || "Sheet";
    var base = n, i = 2;
    while (taken.indexOf(n) >= 0) { var suf = " (" + i++ + ")"; n = base.slice(0, 31 - suf.length) + suf; }
    return n;
  }

  // bytes + file name -> { wb, encoding }. opts.raw keeps CSV cells as typed (leading zeros stay).
  // cellNF keeps each cell's number format: without it a date, a percentage or a currency comes out of xls -> xlsx
  // or CSV -> xlsx as a bare number (2026/12/22 as 46378).
  function readWorkbook(XLSX, bytes, name, opts) {
    var e = ext(name), raw = !!(opts && opts.raw);
    if (e === "json") {
      var t = decodeText(bytes).text;
      var v;
      try { v = JSON.parse(t.replace(/^\uFEFF/, "")); } catch (err) { throw new Error("json-parse"); }
      return { wb: jsonToWorkbook(XLSX, v), encoding: "UTF-8" };
    }
    if (TEXT_IN.indexOf(e) >= 0 || e === "html" || e === "htm") {
      var d = decodeText(bytes);
      var o = { type: "string", raw: raw, dense: false, cellNF: true };
      if (e === "tsv" || e === "tab") o.FS = "\t";
      return { wb: XLSX.read(d.text, o), encoding: d.encoding };
    }
    return { wb: XLSX.read(bytes, { type: "array", cellDates: false, cellNF: true }), encoding: null };
  }

  // JSON has no dates: a date cell is a number with a date format, so give its text as shown (CSV does the same) instead of 46378
  function datesAsText(XLSX, ws) {
    var out = {};
    Object.keys(ws).forEach(function (k) {
      var c = ws[k];
      out[k] = k.charAt(0) !== "!" && c && c.t === "n" && c.z && XLSX.SSF.is_date(c.z)
        ? { t: "s", v: c.w != null ? c.w : XLSX.SSF.format(c.z, c.v) } : c;
    });
    return out;
  }

  function fileSafe(s) { return String(s).replace(/[\\\/:*?"<>|]+/g, "_").trim() || "Sheet"; }

  // Which sheets: "all" or a sheet name. Returns [{ name, data: Uint8Array, mime, sheets }].
  function writeSheets(XLSX, wb, fmt, which, baseName, opts) {
    var spec = SHEET_OUT[fmt];
    if (!spec) throw new Error("unknown format " + fmt);
    var names = which && which !== "all" ? [which] : wb.SheetNames.slice();
    if (names.some(function (n) { return wb.SheetNames.indexOf(n) < 0; })) throw new Error("no-sheet");
    var bom = !opts || opts.bom !== false;
    function enc(text, withBom) { return utf8((withBom ? "\uFEFF" : "") + text); }
    if (spec.multi) {
      var book = wb;
      if (names.length !== wb.SheetNames.length) {
        book = XLSX.utils.book_new();
        names.forEach(function (n) { XLSX.utils.book_append_sheet(book, wb.Sheets[n], n); });
      }
      var out = XLSX.write(book, { bookType: spec.book, type: "array", compression: true });
      return [{ name: baseName + "." + fmt, data: new Uint8Array(out), mime: spec.mime, sheets: names.length }];
    }
    return names.map(function (n) {
      var ws = wb.Sheets[n], data;
      if (spec.text) data = enc(XLSX.utils.sheet_to_csv(ws, { FS: spec.text }), bom && fmt === "csv");
      else if (spec.json) data = enc(JSON.stringify(XLSX.utils.sheet_to_json(datesAsText(XLSX, ws), { defval: null }), null, 2), false);
      else {
        var one = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(one, ws, n);
        var w = XLSX.write(one, { bookType: spec.book, type: fmt === "html" ? "string" : "array" });
        data = typeof w === "string" ? enc(w, false) : new Uint8Array(w);
      }
      var name = names.length > 1 || (which && which !== "all" && wb.SheetNames.length > 1)
        ? baseName + "-" + fileSafe(n) + "." + fmt : baseName + "." + fmt;
      return { name: name, data: data, mime: spec.mime, sheets: 1 };
    });
  }

  return {
    ext: ext, baseName: baseName, outName: outName, uniqueNames: uniqueNames, formatBytes: formatBytes,
    isHeic: isHeic, isPdf: isPdf, imageSize: imageSize, fitSize: fitSize, parsePageRange: parsePageRange, parseTime: parseTime,
    VIDEO_OUT: VIDEO_OUT, videoArgs: videoArgs, ffmpegInputName: ffmpegInputName, progressRatio: progressRatio,
    parseDuration: parseDuration, crc32: crc32, SHEET_OUT: SHEET_OUT, decodeText: decodeText, jsonToWorkbook: jsonToWorkbook,
    readWorkbook: readWorkbook, writeSheets: writeSheets, safeSheetName: safeSheetName, makeZip: makeZip, imagesToPdf: imagesToPdf, mergePdfs: mergePdfs, A4: A4
  };
});
