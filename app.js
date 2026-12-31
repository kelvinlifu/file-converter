// The page: three tabs, each with its own file list, options and results. Everything runs in this browser;
// the only network requests are this site's own files and, the first time a video is converted, ffmpeg's core
// from jsDelivr (kept in the Cache API afterwards). Pure helpers live in core.js (window.FC).
(function () {
  "use strict";
  var FC = window.FC;
  var $ = function (id) { return document.getElementById(id); };
  var abs = function (path) { return new URL(path, location.href).href; };

  var FFMPEG_CORE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/";
  var FFMPEG_CACHE = "file-converter-ffmpeg-core-0.12.10";
  // Checked by hash like SheetJS: the core runs the picked file, so bytes from jsDelivr (or the cache) that aren't @ffmpeg/core 0.12.10's are refused.
  // From the npm tarball that package-lock.json pins (its sha512 checked); the tests answer jsDelivr with node_modules' copy, so they check these too
  var FFMPEG_SHA384 = {
    "ffmpeg-core.js": "9KlAmgHu5wDqdgQvFhQGZOtKdCwGcMppDhM/kBkUpZ5LS7KGuAHbE+NgtJQEf84i",
    "ffmpeg-core.wasm": "U1VDhkPYrM3wTCT4/vjSpSsKqG/UjljYrYCI4hBSJ02svbCkxuCi6U6u/peg5vpW"
  };
  var MAX_PIXELS = 16777216;            // iOS Safari refuses bigger canvases
  // A picture is decoded whole before it is scaled down: 4 bytes a pixel, so a 200 MP photo takes 800 MB, which closes a phone's tab.
  // On a phone, one bigger than this (by its header, see FC.imageSize) is refused up front instead; 108 MP phone photos still go
  var MAX_DECODE = 120e6;
  var PHONE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform || ""));
  var TAB_KEY = "file-converter-tab";
  // SheetJS Community Edition comes from its own CDN (the npm registry only has an old version). Checked by hash.
  var SHEETJS_URL = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
  var SHEETJS_SHA384 = "EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT";
  var SHEETJS_CACHE = "file-converter-sheetjs-0.20.3";

  // ---------- small helpers ----------

  function radio(name) {
    var el = document.querySelector('input[name="' + name + '"]:checked');
    return el ? el.value : "";
  }

  function head(file, n) {
    return file.slice(0, n || 16).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }

  var scripts = {};
  function loadScript(src) {
    if (!scripts[src]) {
      scripts[src] = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = src; s.onload = resolve;
        s.onerror = function () { delete scripts[src]; reject(new Error("load " + src)); };
        document.head.appendChild(s);
      });
    }
    return scripts[src];
  }

  function setStatus(el, text, isErr) {
    el.textContent = text || "";
    el.classList.toggle("err", !!isErr);
  }

  // A status line whose middle keeps changing (a percentage, the bytes downloaded): the status lines are aria-live, so that part is
  // aria-hidden and only the words around it are read out once, not every time the number moves (the bar is a progressbar to ask instead)
  function setCounting(el, before, count, after) {
    var sp = el.querySelector(".count");
    if (!sp || el.firstChild.nodeValue !== before || (el.lastChild.nodeValue || "") !== (after || "")) {
      el.textContent = before;
      sp = document.createElement("span"); sp.className = "count"; sp.setAttribute("aria-hidden", "true");
      el.appendChild(sp); el.appendChild(document.createTextNode(after || ""));
      el.classList.remove("err");
    }
    sp.textContent = count;
  }

  // Our own messages as they are; anything else (the browser's or a library's, usually English) gets a plain Chinese line first, the original kept in brackets
  function errText(err) {
    var m = err && (err.userMessage || err.message) || String(err);
    return err && err.userMessage ? m : "轉不了，可能是檔案壞了、太大，或這個瀏覽器不支援（" + m + "）";
  }

  function userError(msg) { var e = new Error(msg); e.userMessage = msg; return e; }

  // ---------- tabs ----------

  var TABS = ["image", "video", "pdf", "sheet"];
  function showTab(name) {
    if (TABS.indexOf(name) < 0) name = "image";
    TABS.forEach(function (t) {
      $("tab-" + t).setAttribute("aria-selected", t === name ? "true" : "false");
      $("pane-" + t).hidden = t !== name;
    });
    try { localStorage.setItem(TAB_KEY, name); } catch (e) {}
  }
  TABS.forEach(function (t) { $("tab-" + t).addEventListener("click", function () { showTab(t); }); });
  try { showTab(localStorage.getItem(TAB_KEY) || "image"); } catch (e) { showTab("image"); }

  // ---------- picking files ----------

  // A drop zone (label wrapping a file input). onFiles gets a plain array of File.
  function setupDrop(label, input, onFiles) {
    input.addEventListener("change", function () {
      var files = Array.prototype.slice.call(input.files || []);
      input.value = "";
      if (files.length) onFiles(files);
    });
    ["dragenter", "dragover"].forEach(function (ev) {
      label.addEventListener(ev, function (e) { e.preventDefault(); label.classList.add("over"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      label.addEventListener(ev, function () { label.classList.remove("over"); });
    });
    label.addEventListener("drop", function (e) {
      e.preventDefault();
      var files = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []);
      if (!input.multiple) files = files.slice(0, 1);
      if (files.length) onFiles(files);
    });
  }

  // The list of picked files, with move up / down and remove when `reorder`.
  function renderPicked(ul, list, reorder, onChange) {
    ul.textContent = "";
    list.forEach(function (f, i) {
      var li = document.createElement("li");
      var n = document.createElement("span"); n.className = "n"; n.textContent = (reorder ? (i + 1) + ". " : "") + f.name;
      var s = document.createElement("span"); s.className = "s"; s.textContent = FC.formatBytes(f.size);
      li.appendChild(n); li.appendChild(s);
      // `to`: the row the item is in afterwards, where the focus goes back (onChange rebuilds the list, which drops it).
      // `text` (↑ ↓ ✕) picks the line icon drawn on the button and is kept in data-act for refocus; the button is named by its aria-label.
      function btn(text, label, disabled, to, fn) {
        var b = document.createElement("button"); b.type = "button"; b.dataset.act = text; b.innerHTML = PICK_ICONS[text]; b.setAttribute("aria-label", label + "：" + f.name);
        b.disabled = disabled; b.addEventListener("click", function () { fn(); refocus(ul, to, text); }); li.appendChild(b);
      }
      if (reorder) {
        btn("↑", "往上移", i === 0, i - 1, function () { list.splice(i - 1, 0, list.splice(i, 1)[0]); onChange(); });
        btn("↓", "往下移", i === list.length - 1, i + 1, function () { list.splice(i + 1, 0, list.splice(i, 1)[0]); onChange(); });
      }
      btn("✕", "移除", false, i, function () { list.splice(i, 1); onChange(); });
      ul.appendChild(li);
    });
  }

  // Line icons for the picked list's buttons, drawn like the header's .ico (stroke 2 of 24), instead of ↑ ↓ ✕ characters that change with the font
  var PICK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  var PICK_ICONS = {
    "↑": PICK_SVG + '<path d="M12 19V5M6 11l6-6 6 6"/></svg>',
    "↓": PICK_SVG + '<path d="M12 5v14M6 13l6 6 6-6"/></svg>',
    "✕": PICK_SVG + '<path d="M6 6l12 12M18 6 6 18"/></svg>'
  };

  // The same button of row i (or the last row), else another of its buttons that is on; nothing when the list is empty
  function refocus(ul, i, text) {
    var li = ul.children[Math.min(i, ul.children.length - 1)];
    if (!li) return;
    var on = Array.prototype.filter.call(li.querySelectorAll("button"), function (b) { return !b.disabled; });
    var b = on.filter(function (b) { return b.dataset.act === text; })[0] || on[0];
    if (b) b.focus();
  }

  // ---------- results ----------

  // One results area: a list of { name, blob } with download links, plus 打包下載 / 分享 for several.
  function Results(ul, allbar) {
    this.ul = ul; this.allbar = allbar; this.items = []; this.urls = [];
  }
  Results.prototype.clear = function () {
    this.urls.forEach(function (u) { URL.revokeObjectURL(u); });
    this.urls = []; this.items = []; this.ul.textContent = "";
    if (this.allbar) { this.allbar.textContent = ""; this.allbar.hidden = true; }
  };
  Results.prototype.add = function (name, blob, note) {
    var url = URL.createObjectURL(blob); this.urls.push(url);
    this.items.push({ name: name, blob: blob });
    var li = document.createElement("li");
    var thumb;
    if (/^image\//.test(blob.type)) { thumb = document.createElement("img"); thumb.src = url; thumb.alt = ""; }
    else { thumb = document.createElement("span"); thumb.textContent = (FC.ext(name) || "?").toUpperCase(); }
    thumb.className = "thumb";
    var mid = document.createElement("div");
    var n = document.createElement("div"); n.className = "n"; n.textContent = name;
    var s = document.createElement("div"); s.className = "s"; s.textContent = FC.formatBytes(blob.size) + (note ? " · " + note : "");
    mid.appendChild(n); mid.appendChild(s);
    var a = document.createElement("a"); a.className = "dl"; a.href = url; a.download = name; a.textContent = "下載"; a.setAttribute("aria-label", "下載 " + name);
    li.appendChild(thumb); li.appendChild(mid); li.appendChild(a);
    if (/^(video|audio)\//.test(blob.type)) {
      var media = document.createElement(/^video/.test(blob.type) ? "video" : "audio");
      media.src = url; media.controls = true; media.preload = "metadata"; media.playsInline = true;
      li.appendChild(media);
    }
    this.ul.appendChild(li);
    this.renderAll();
  };
  Results.prototype.fail = function (name, msg) {
    var li = document.createElement("li"); li.className = "bad";
    var thumb = document.createElement("span"); thumb.className = "thumb"; thumb.innerHTML = PICK_ICONS["✕"];   // the same drawn cross as the picked list, not the font's ✕
    var mid = document.createElement("div");
    var n = document.createElement("div"); n.className = "n"; n.textContent = name;
    var s = document.createElement("div"); s.className = "s"; s.textContent = msg;
    mid.appendChild(n); mid.appendChild(s);
    li.appendChild(thumb); li.appendChild(mid); li.appendChild(document.createElement("span"));
    this.ul.appendChild(li);
  };
  Results.prototype.renderAll = function () {
    var self = this, bar = this.allbar;
    if (!bar) return;
    bar.textContent = "";
    if (this.items.length < 2) { bar.hidden = true; return; }
    bar.hidden = false;
    var zip = document.createElement("button"); zip.type = "button"; zip.className = "ghost"; zip.textContent = "全部打包下載（ZIP）";
    zip.addEventListener("click", function () { self.downloadZip(zip); });
    bar.appendChild(zip);
    var files = this.items.map(function (it) { return new File([it.blob], it.name, { type: it.blob.type }); });
    if (navigator.canShare && navigator.canShare({ files: files })) {
      var share = document.createElement("button"); share.type = "button"; share.className = "ghost"; share.textContent = "分享／存到相簿";
      share.addEventListener("click", function () { navigator.share({ files: files }).catch(function () {}); });
      bar.appendChild(share);
    }
  };
  Results.prototype.downloadZip = function (btn) {
    var self = this;
    btn.disabled = true;
    Promise.all(this.items.map(function (it) { return it.blob.arrayBuffer(); })).then(function (bufs) {
      var data = FC.makeZip(self.items.map(function (it, i) { return { name: it.name, data: new Uint8Array(bufs[i]) }; }));
      var url = URL.createObjectURL(new Blob([data], { type: "application/zip" }));
      var a = document.createElement("a"); a.href = url; a.download = "轉換結果.zip";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    }).finally(function () { btn.disabled = false; });
  };

  // ---------- images: decode and encode ----------

  // Returns something drawable with width / height (ImageBitmap or <img>). HEIC goes through heic-to when the
  // browser can't read it itself (Safari can).
  function decodeImage(file) {
    return head(file, 262144).then(function (h) {   // a JPEG's size comes after its EXIF
      var size = PHONE ? FC.imageSize(h) : null;
      if (size && size.w * size.h > MAX_DECODE) {
        throw userError("這張圖片有 " + Math.round(size.w * size.h / 1e6) + " 百萬像素（" + size.w + "×" + size.h + "），手機直接讀可能讓頁面當掉；請先用相簿或電腦縮小再轉");
      }
      return createImageBitmap(file).catch(function () {
        if (FC.isHeic(file.name, file.type, h)) {
          return loadScript("vendor/heic-to.js").then(function () {
            return window.HeicTo({ blob: file, type: "bitmap" });
          });
        }
        return new Promise(function (resolve, reject) {
          var url = URL.createObjectURL(file), img = new Image();
          img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
          img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("decode")); };
          img.src = url;
        });
      }).catch(function () {
        throw userError("這個瀏覽器讀不了這張圖片");
      });
    });
  }

  var MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", pdf: "application/pdf" };
  var FMT_NAME = { jpg: "JPG", png: "PNG", webp: "WebP" };

  function drawToCanvas(src, w, h, whiteBg) {
    var c = document.createElement("canvas");
    c.width = w; c.height = h;
    var ctx = c.getContext("2d");
    if (whiteBg) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, 0, 0, w, h);
    return c;
  }

  function canvasToBlob(c, fmt, quality) {
    return new Promise(function (resolve, reject) {
      c.toBlob(function (b) {
        if (!b) return reject(userError("存檔失敗，圖片可能太大"));
        if (b.type !== MIME[fmt]) return reject(userError("這個瀏覽器不能存成 " + FMT_NAME[fmt]));
        resolve(b);
      }, MIME[fmt], quality);
    });
  }

  // file -> { blob, scaled } in fmt, long side at most maxSide (0 = keep).
  function convertImage(file, fmt, quality, maxSide) {
    return decodeImage(file).then(function (src) {
      var size = FC.fitSize(src.width, src.height, maxSide, MAX_PIXELS);
      var c = drawToCanvas(src, size.w, size.h, fmt === "jpg");
      if (src.close) src.close();
      return canvasToBlob(c, fmt, fmt === "png" ? undefined : quality).then(function (blob) {
        c.width = c.height = 0;
        return { blob: blob, w: size.w, h: size.h, scaled: size.scaled };
      });
    });
  }

  // ---------- 圖片 tab ----------

  var img = { list: [], running: false, results: new Results($("imgResults"), $("imgAll")) };
  function imgChanged() {
    renderPicked($("imgPicked"), img.list, false, imgChanged);
    $("imgGo").disabled = !img.list.length || img.running;   // picking more while a batch runs mustn't start a second one into the same results
  }
  setupDrop($("imgDrop"), $("imgFiles"), function (files) { img.list = img.list.concat(files); imgChanged(); });
  function imgFmtChanged() { $("imgQualityBox").hidden = radio("imgFmt") === "png"; }
  document.querySelectorAll('input[name="imgFmt"]').forEach(function (r) { r.addEventListener("change", imgFmtChanged); });
  $("imgQuality").addEventListener("input", function () { $("imgQualityVal").textContent = this.value; });
  imgFmtChanged();

  $("imgGo").addEventListener("click", function () {
    var fmt = radio("imgFmt"), q = +$("imgQuality").value / 100, max = +$("imgMax").value;
    var files = img.list.slice(), names = FC.uniqueNames(files.map(function (f) { return FC.outName(f.name, fmt); }));
    var ok = 0, bad = 0;
    img.results.clear();
    img.running = true; $("imgGo").disabled = true;
    var chain = Promise.resolve();
    files.forEach(function (f, i) {
      chain = chain.then(function () {
        setStatus($("imgStatus"), "轉換中 " + (i + 1) + " / " + files.length + "…");
        return convertImage(f, fmt, q, max).then(function (r) {
          ok++; img.results.add(names[i], r.blob, r.w + "×" + r.h + (r.scaled ? "（已縮小）" : ""));
        }, function (err) { bad++; img.results.fail(f.name, errText(err)); });
      });
    });
    chain.then(function () {
      setStatus($("imgStatus"), "完成 " + ok + " 張" + (bad ? "，" + bad + " 張失敗" : ""), bad > 0 && ok === 0);
      img.running = false; $("imgGo").disabled = !img.list.length;
    });
  });

  // ---------- 影音 tab ----------

  // run: bumped by every start and by 取消, so a run that was cancelled (or overtaken) stops touching the page
  var vid = { file: null, ff: null, loading: null, running: false, run: 0, results: new Results($("vidResults"), null) };
  function vidChanged() {
    renderPicked($("vidPicked"), vid.file ? [vid.file] : [], false, function () { vid.file = null; vidChanged(); });
    $("vidGo").disabled = !vid.file || vid.running;
  }
  setupDrop($("vidDrop"), $("vidFile"), function (files) { vid.file = files[0]; vidChanged(); });
  function vidFmtChanged() {
    var f = radio("vidFmt");
    $("vidSizeBox").hidden = f === "mp3" || f === "gif";
    $("gifBox").hidden = f !== "gif";
  }
  document.querySelectorAll('input[name="vidFmt"]').forEach(function (r) { r.addEventListener("change", vidFmtChanged); });
  vidFmtChanged();

  function vidBar(ratio) {
    $("vidBar").hidden = ratio == null;
    $("vidBar").firstElementChild.style.width = Math.round((ratio || 0) * 100) + "%";
    $("vidBar").setAttribute("aria-valuenow", Math.round((ratio || 0) * 100));
  }

  function sha384(buf) {
    return crypto.subtle.digest("SHA-384", buf).then(function (d) {
      var b = new Uint8Array(d), s = "";
      for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
      return btoa(s);
    });
  }

  // Fetch url once and keep it in the Cache API (cacheName), so a library downloads only the first time.
  // With `hash` (base64 SHA-384), bytes that don't match are refused, cached copy or not.
  function cachedBlobURL(url, mime, onProgress, cacheName, hash) {
    var checked = false;   // a fresh download is hashed before it is cached: no need to hash those bytes again below (the wasm is 32 MB)
    var cachePromise = (typeof caches !== "undefined" ? caches.open(cacheName || FFMPEG_CACHE) : Promise.reject()).catch(function () { return null; });
    return cachePromise.then(function (cache) {
      return (cache ? cache.match(url) : Promise.resolve(null)).then(function (hit) {
        if (hit) return hit.arrayBuffer();
        return fetch(url).then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          // A compressed answer's content-length is the compressed size, smaller than what is read: then there is no total to show
          var enc = res.headers.get("content-encoding"), total = enc && enc !== "identity" ? 0 : +res.headers.get("content-length") || 0;
          if (!res.body || !onProgress) return res.arrayBuffer();
          var reader = res.body.getReader(), chunks = [], got = 0;
          function pump() {
            return reader.read().then(function (r) {
              if (r.done) return;
              chunks.push(r.value); got += r.value.length;
              if (got > total) total = 0;   // compressed after all (the header wasn't readable cross-origin): never past 100 %
              onProgress(got, total);
              return pump();
            });
          }
          return pump().then(function () {
            var out = new Uint8Array(got), pos = 0;
            chunks.forEach(function (c) { out.set(c, pos); pos += c.length; });
            return out.buffer;
          });
        }).then(function (buf) {
          return (hash ? sha384(buf) : Promise.resolve(null)).then(function (h) {
            if (hash && h !== hash) throw userError("下載到的程式檔跟預期的不一樣，為了安全先停止");
            checked = true;
            if (cache) cache.put(url, new Response(buf.slice(0), { headers: { "content-type": mime } })).catch(function () {});
            return buf;
          });
        });
      });
    }).then(function (buf) {
      return (hash && !checked ? sha384(buf) : Promise.resolve(hash)).then(function (h) {
        if (hash && h !== hash) {
          if (typeof caches !== "undefined") caches.open(cacheName || FFMPEG_CACHE).then(function (c) { c.delete(url); }).catch(function () {});
          throw userError("下載到的程式檔跟預期的不一樣，為了安全先停止");
        }
        return URL.createObjectURL(new Blob([buf], { type: mime }));
      });
    });
  }

  function getFFmpeg() {
    if (vid.ff) return Promise.resolve(vid.ff);
    setStatus($("vidStatus"), "準備轉檔程式…");
    // 取消 during the first download doesn't stop it: the next 開始轉換 waits for that one instead of downloading again
    if (vid.loading) return vid.loading;
    vid.loading = import(abs("vendor/ffmpeg/index.js")).then(function (mod) {
      return cachedBlobURL(FFMPEG_CORE + "ffmpeg-core.js", "text/javascript", null, FFMPEG_CACHE, FFMPEG_SHA384["ffmpeg-core.js"]).then(function (coreURL) {
        return cachedBlobURL(FFMPEG_CORE + "ffmpeg-core.wasm", "application/wasm", function (got, total) {
          if (!vid.running) return;   // cancelled: keep 已取消 on screen while it finishes in the background
          setCounting($("vidStatus"), "下載轉檔程式 ", FC.formatBytes(got) + (total ? " / " + FC.formatBytes(total) : ""), "（只有第一次）");
          vidBar(total ? got / total : null);
        }, FFMPEG_CACHE, FFMPEG_SHA384["ffmpeg-core.wasm"]).then(function (wasmURL) {
          var ff = new mod.FFmpeg();
          return ff.load({ coreURL: coreURL, wasmURL: wasmURL }).then(function () { vid.ff = ff; return ff; });
        });
      });
    }).catch(function (err) {
      if (err && err.userMessage) throw err;
      throw userError("轉檔程式載入失敗，請確認有網路再試一次");
    }).finally(function () { vid.loading = null; });
    return vid.loading;
  }

  $("vidGo").addEventListener("click", function () {
    var file = vid.file, fmt = radio("vidFmt");
    var start = FC.parseTime($("vidStart").value), len = FC.parseTime($("vidLen").value);
    if (start === null || len === null) { setStatus($("vidStatus"), "開始時間或長度看不懂，請填秒數或像 1:05 這樣", true); return; }
    vid.results.clear();
    var run = ++vid.run;
    vid.running = true; $("vidGo").disabled = true; $("vidCancel").hidden = false;
    vidBar(0);
    var outName = FC.outName(file.name, fmt), duration = null, lastLines = [], ff;
    var onLog = function (e) {
      var d = FC.parseDuration(e.message);
      if (d != null && duration == null) duration = d;
      lastLines.push(e.message); if (lastLines.length > 8) lastLines.shift();
    };
    var onProgress = function (e) {
      var total = len > 0 ? len : (duration != null ? Math.max(0, duration - (start || 0)) : null);
      var r = FC.progressRatio(e.time, total);
      if (r == null && e.progress >= 0 && e.progress <= 1) r = e.progress;
      if (r != null) { vidBar(r); setCounting($("vidStatus"), "轉換中 ", Math.round(r * 100) + "%"); }
    };
    var inDir = "/in", inPath = inDir + "/" + FC.ffmpegInputName(file.name), out = "output." + fmt, mounted = false;
    getFFmpeg().then(function (f) {
      ff = f;
      if (vid.run !== run) throw userError("已取消");
      setStatus($("vidStatus"), "轉換中…");
      ff.on("log", onLog); ff.on("progress", onProgress);
      return ff.createDir(inDir).catch(function () {}).then(function () {
        // WORKERFS reads the File where it is instead of copying it into memory first.
        return ff.mount("WORKERFS", { files: [new File([file], FC.ffmpegInputName(file.name), { type: file.type })] }, inDir);
      }).then(function () {
        mounted = true;
        return ff.exec(FC.videoArgs({
          input: inPath, output: out, format: fmt, height: +$("vidSize").value,
          start: start, duration: len, gifWidth: +$("gifWidth").value, gifFps: +$("gifFps").value
        }));
      }).then(function (code) {
        if (code !== 0) {
          var tail = lastLines.join("\n");
          if (/does not contain any stream|Output file .* does not contain|matches no streams/i.test(tail)) throw userError(fmt === "mp3" ? "這個檔案沒有聲音" : "這個檔案裡沒有可以轉的影像或聲音");
          if (/Invalid data found|could not find codec|Unknown format/i.test(tail)) throw userError("讀不了這個檔案的格式");
          throw userError("轉換失敗（代碼 " + code + "）");
        }
        return ff.readFile(out);
      }).then(function (data) {
        if (!data || !data.length) throw userError("轉出來是空的，可能開始時間超過影片長度");
        vid.results.add(outName, new Blob([data], { type: FC.VIDEO_OUT[fmt] }));
        setStatus($("vidStatus"), "完成");
        vidBar(1);
        return ff.deleteFile(out).catch(function () {});
      });
    }).catch(function (err) {
      if (vid.run !== run) return;
      // ffmpeg itself broke off (not a conversion that ended with an exit code): mostly out of memory on a big file.
      // That copy is left in a broken state, so drop it: the next 開始轉換 loads a fresh one from the cache instead of failing again
      if (ff && vid.ff === ff && !(err && err.userMessage)) {
        try { ff.terminate(); } catch (e) {}
        vid.ff = null;
        err = userError("轉換中斷了，可能是檔案太大、這台裝置的記憶體不夠。可以選小一點的尺寸或剪短一點再試。");
      }
      vidBar(null); setStatus($("vidStatus"), errText(err), true);
    }).finally(function () {
      if (ff && vid.ff === ff) {
        ff.off("log", onLog); ff.off("progress", onProgress);
        if (mounted) ff.unmount(inDir).catch(function () {});
      }
      if (vid.run === run) { vid.running = false; $("vidCancel").hidden = true; }
      vidChanged();
    });
  });

  $("vidCancel").addEventListener("click", function () {
    vid.running = false; vid.run++;
    if (vid.ff) { try { vid.ff.terminate(); } catch (e) {} vid.ff = null; }
    vidBar(null);
    setStatus($("vidStatus"), "已取消");
    $("vidCancel").hidden = true;
    vidChanged();
  });

  // ---------- PDF tab ----------

  var pdfResults = new Results($("pdfResults"), $("pdfAll"));
  var MODES = ["img2pdf", "pdf2img", "merge"];
  document.querySelectorAll("#pane-pdf .seg button[data-mode]").forEach(function (b) {
    b.addEventListener("click", function () {
      MODES.forEach(function (m) { $("mode-" + m).hidden = m !== b.dataset.mode; });
      document.querySelectorAll("#pane-pdf .seg button[data-mode]").forEach(function (o) { o.setAttribute("aria-pressed", o === b ? "true" : "false"); });
      setStatus($("pdfStatus"), "");
    });
  });

  function loadPdfLib() { return loadScript("vendor/pdf-lib.min.js").then(function () { return window.PDFLib; }); }

  var pdfjsPromise = null;
  function loadPdfjs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import(abs("vendor/pdfjs/pdf.min.mjs")).then(function (m) {
        m.GlobalWorkerOptions.workerSrc = abs("vendor/pdfjs/pdf.worker.min.mjs");
        return m;
      }, function (e) { pdfjsPromise = null; throw e; });
    }
    return pdfjsPromise;
  }

  // The three modes share the results and the status line: while one runs, none can start (picking more files included)
  var pdfBusy = false;
  function busy(on) {
    pdfBusy = on;
    $("i2pGo").disabled = on || !i2p.list.length; $("p2iGo").disabled = on || !p2i.file; $("mrgGo").disabled = on || mrg.list.length < 2;
  }

  // 圖片合成 PDF
  var i2p = { list: [] };
  function i2pChanged() { renderPicked($("i2pPicked"), i2p.list, true, i2pChanged); $("i2pGo").disabled = !i2p.list.length || pdfBusy; }
  setupDrop($("i2pDrop"), $("i2pFiles"), function (files) { i2p.list = i2p.list.concat(files); i2pChanged(); });
  $("i2pGo").addEventListener("click", function () {
    var files = i2p.list.slice(), mode = radio("i2pPage");
    pdfResults.clear(); busy(true);
    var images = [], chain = loadPdfLib();
    files.forEach(function (f, i) {
      chain = chain.then(function () {
        setStatus($("pdfStatus"), "處理圖片 " + (i + 1) + " / " + files.length + "…");
        // Re-encode every picture as JPEG: turns EXIF rotation, HEIC, WebP, GIF into something pdf-lib embeds the right way up.
        return convertImage(f, "jpg", 0.92, 4096).then(function (r) {
          return r.blob.arrayBuffer().then(function (b) { images.push({ bytes: new Uint8Array(b), kind: "jpg", width: r.w, height: r.h }); });
        }, function (err) { throw userError(f.name + "：" + errText(err)); });
      });
    });
    chain.then(function () {
      setStatus($("pdfStatus"), "產生 PDF…");
      return FC.imagesToPdf(window.PDFLib, images, mode);
    }).then(function (bytes) {
      var name = files.length === 1 ? FC.outName(files[0].name, "pdf") : FC.baseName(files[0].name) + " 等" + files.length + "張.pdf";
      pdfResults.add(name, new Blob([bytes], { type: MIME.pdf }), files.length + " 頁");
      setStatus($("pdfStatus"), "完成");
    }).catch(function (err) { setStatus($("pdfStatus"), errText(err), true); })
      .finally(function () { busy(false); });
  });

  // PDF 轉圖片
  // What PDF.js needs besides its script, fetched one file at a time only when a PDF asks for it: tables for Chinese / Japanese / Korean text whose font
  // isn't in the PDF, the standard symbol fonts, and decoders for JPEG 2000 and JBIG2 (scanners) pictures. Without them that text or picture is left out
  var PDFJS_FILES = { cMapUrl: "cmaps/", standardFontDataUrl: "standard_fonts/", wasmUrl: "wasm/", iccUrl: "iccs/" };
  function pdfjsOptions(data) {
    var o = { data: data, isEvalSupported: false };
    Object.keys(PDFJS_FILES).forEach(function (k) { o[k] = abs("vendor/pdfjs/" + PDFJS_FILES[k]); });
    return o;
  }
  // PDF.js leaves out what it can't read (a broken picture, a table that didn't download) and still finishes the page: that picture is then null
  // in the page's objects, that font an error text in the document's
  function pageHasGaps(page) {
    return [page.objs, page.commonObjs].some(function (objs) {
      return Array.from(objs).some(function (o) { return o[1] === null || typeof o[1] === "string"; });
    });
  }
  var p2i = { file: null };
  function p2iChanged() {
    renderPicked($("p2iPicked"), p2i.file ? [p2i.file] : [], false, function () { p2i.file = null; p2iChanged(); });
    $("p2iGo").disabled = !p2i.file || pdfBusy;
  }
  setupDrop($("p2iDrop"), $("p2iFile"), function (files) { p2i.file = files[0]; p2iChanged(); });
  $("p2iGo").addEventListener("click", function () {
    var file = p2i.file, fmt = radio("p2iFmt"), scale = +$("p2iScale").value, doc;
    pdfResults.clear(); busy(true);
    setStatus($("pdfStatus"), "讀取 PDF…");
    Promise.all([loadPdfjs(), file.arrayBuffer()]).then(function (r) {
      return r[0].getDocument(pdfjsOptions(new Uint8Array(r[1]))).promise.catch(function (err) {
        if (err && err.name === "PasswordException") throw userError("這份 PDF 有密碼，目前還不能處理");
        throw userError("讀不了這份 PDF");
      });
    }).then(function (d) {
      doc = d;
      var pages = FC.parsePageRange($("p2iPages").value, doc.numPages);
      if (!pages) throw userError("頁數看不懂，這份 PDF 有 " + doc.numPages + " 頁，可以填像 1-3,5 這樣");
      var chain = Promise.resolve(), gaps = 0;
      pages.forEach(function (p, i) {
        chain = chain.then(function () {
          setStatus($("pdfStatus"), "轉換第 " + p + " 頁（" + (i + 1) + " / " + pages.length + "）…");
          return doc.getPage(p).then(function (page) {
            var vp = page.getViewport({ scale: scale });
            var size = FC.fitSize(vp.width, vp.height, 0, MAX_PIXELS);
            if (size.scaled) vp = page.getViewport({ scale: scale * size.w / vp.width });
            var c = document.createElement("canvas");
            c.width = size.w; c.height = size.h;   // fitSize's own numbers: rounding the scaled viewport again could go over the cap
            var ctx = c.getContext("2d");
            ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
            return page.render({ canvas: c, canvasContext: ctx, viewport: vp }).promise.then(function () {
              return canvasToBlob(c, fmt, fmt === "jpg" ? 0.92 : undefined);
            }).then(function (blob) {
              var gap = pageHasGaps(page);
              if (gap) gaps++;
              pdfResults.add(FC.outName(file.name, fmt, "-p" + p), blob, c.width + "×" + c.height + (gap ? " · 可能有字或圖沒畫出來" : ""));
              c.width = c.height = 0;
              page.cleanup();
            });
          });
        });
      });
      return chain.then(function () { setStatus($("pdfStatus"), "完成 " + pages.length + " 頁" + (gaps ? "，其中 " + gaps + " 頁可能有字或圖沒畫出來，請打開看一下；連上網路再轉一次有時就好了" : "")); });
    }).catch(function (err) { setStatus($("pdfStatus"), errText(err), true); })
      .finally(function () {
        busy(false);
        if (doc) { try { Promise.resolve(doc.destroy()).catch(function () {}); } catch (e) {} }
      });
  });

  // 合併 PDF
  var mrg = { list: [] };
  function mrgChanged() { renderPicked($("mrgPicked"), mrg.list, true, mrgChanged); $("mrgGo").disabled = mrg.list.length < 2 || pdfBusy; }
  setupDrop($("mrgDrop"), $("mrgFiles"), function (files) { mrg.list = mrg.list.concat(files); mrgChanged(); });
  $("mrgGo").addEventListener("click", function () {
    var files = mrg.list.slice();
    pdfResults.clear(); busy(true);
    setStatus($("pdfStatus"), "合併中…");
    Promise.all([loadPdfLib()].concat(files.map(function (f) { return f.arrayBuffer(); }))).then(function (r) {
      return FC.mergePdfs(r[0], r.slice(1).map(function (b) { return new Uint8Array(b); }));
    }).then(function (res) {
      pdfResults.add(FC.baseName(files[0].name) + "-合併.pdf", new Blob([res.bytes], { type: MIME.pdf }), res.pages + " 頁");
      setStatus($("pdfStatus"), "完成，共 " + res.pages + " 頁");
    }).catch(function (err) {
      if (err && err.index != null) {
        var n = files[err.index].name;
        err = userError(err.message === "encrypted" ? n + " 有密碼，目前還不能合併" : n + " 讀不了，可能不是 PDF 或檔案壞了");
      }
      setStatus($("pdfStatus"), errText(err), true);
    }).finally(function () { busy(false); });
  });

  // ---------- 試算表 tab ----------

  var sheetLib = null;
  function loadSheetJS() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (!sheetLib) {
      sheetLib = cachedBlobURL(SHEETJS_URL, "text/javascript", function (got, total) {
        setCounting($("shtStatus"), "下載試算表程式 ", FC.formatBytes(got) + (total ? " / " + FC.formatBytes(total) : ""), "（只有第一次）");
      }, SHEETJS_CACHE, SHEETJS_SHA384).then(function (url) {
        return loadScript(url);
      }).then(function () {
        if (!window.XLSX) throw new Error("no XLSX");
        return window.XLSX;
      }).catch(function (err) {
        sheetLib = null;
        if (err && err.userMessage) throw err;
        throw userError("試算表程式載入失敗，請確認有網路再試一次");
      });
    }
    return sheetLib;
  }

  var sht = { list: [], running: false, results: new Results($("shtResults"), $("shtAll")), sheets: null };

  function shtWhichOptions(names) {
    var sel = $("shtWhich"), keep = sel.value;
    sel.textContent = "";
    function opt(v, t) { var o = document.createElement("option"); o.value = v; o.textContent = t; sel.appendChild(o); }
    opt("all", "全部");
    if (names) names.forEach(function (n) { opt("sheet:" + n, n); });
    else opt("first", "只要第一張");
    sel.value = Array.prototype.some.call(sel.options, function (o) { return o.value === keep; }) ? keep : "all";
    $("shtWhichHint").textContent = names ? "這個檔案有 " + names.length + " 張工作表。" : "選一個檔案時，可以挑其中一張工作表。";
  }

  function shtRead(file, XLSX) {
    return file.arrayBuffer().then(function (b) {
      try { return FC.readWorkbook(XLSX, new Uint8Array(b), file.name, { raw: $("shtRaw").checked }); }
      catch (err) {
        if (/json/.test(err.message)) throw userError("JSON 要是一串資料（陣列），或「工作表名稱：陣列」的物件");
        if (/password|encrypt/i.test(err.message)) throw userError("這個檔案有密碼，目前還不能處理");
        throw userError("讀不了這個檔案，可能不是試算表或檔案壞了");
      }
    });
  }

  // Only what reading the picked file put there (SheetJS's first download, an old read error), never a batch's 轉換中 or 完成
  function clearSheetNote() {
    var st = $("shtStatus");
    if (!sht.running && (st.classList.contains("err") || st.querySelector(".count"))) setStatus(st, "");
  }

  function shtChanged() {
    // A read error was about the file picked then: once the list changes it no longer applies
    if (!sht.running && $("shtStatus").classList.contains("err")) setStatus($("shtStatus"), "");
    renderPicked($("shtPicked"), sht.list, false, shtChanged);
    $("shtGo").disabled = !sht.list.length || sht.running;
    sht.sheets = null;
    shtWhichOptions(null);
    if (sht.list.length === 1) {
      var f = sht.list[0];
      // While a batch runs the status line is its (轉換中 n / m…): leave it alone; a bad file then fails on its own line when converted
      loadSheetJS().then(function (XLSX) { return shtRead(f, XLSX); }).then(function (r) {
        if (sht.list.length === 1 && sht.list[0] === f) { sht.sheets = r.wb.SheetNames; shtWhichOptions(r.wb.SheetNames); clearSheetNote(); }
      }).catch(function (err) { if (sht.list[0] === f && !sht.running) setStatus($("shtStatus"), errText(err), true); });
    }
  }
  setupDrop($("shtDrop"), $("shtFiles"), function (files) { sht.list = sht.list.concat(files); shtChanged(); });
  $("shtRaw").addEventListener("change", function () { if (sht.list.length === 1) shtChanged(); });

  $("shtGo").addEventListener("click", function () {
    var fmt = $("shtFmt").value, which = $("shtWhich").value, files = sht.list.slice();
    var bom = $("shtBom").checked, ok = 0, bad = 0, outs = [];
    sht.results.clear(); sht.running = true; $("shtGo").disabled = true;
    loadSheetJS().then(function (XLSX) {
      var chain = Promise.resolve();
      files.forEach(function (f, i) {
        chain = chain.then(function () {
          setStatus($("shtStatus"), "轉換中 " + (i + 1) + " / " + files.length + "…");
          return shtRead(f, XLSX).then(function (r) {
            var sheet = which === "all" ? "all" : which === "first" ? r.wb.SheetNames[0] : which.slice(6);
            if (sheet !== "all" && r.wb.SheetNames.indexOf(sheet) < 0) sheet = r.wb.SheetNames[0];
            FC.writeSheets(XLSX, r.wb, fmt, sheet, FC.baseName(f.name), { bom: bom }).forEach(function (o) {
              var note = o.sheets > 1 ? o.sheets + " 張工作表" : "";
              if (r.encoding && r.encoding !== "UTF-8") note = (note ? note + " · " : "") + "原檔是 " + r.encoding;
              outs.push({ name: o.name, blob: new Blob([o.data], { type: o.mime }), note: note });
            });
            ok++;
          }).catch(function (err) { bad++; sht.results.fail(f.name, errText(err)); });
        });
      });
      return chain;
    }).then(function () {
      var names = FC.uniqueNames(outs.map(function (o) { return o.name; }));
      outs.forEach(function (o, i) { sht.results.add(names[i], o.blob, o.note); });
      setStatus($("shtStatus"), "完成 " + ok + " 個檔案" + (bad ? "，" + bad + " 個失敗" : ""), bad > 0 && ok === 0);
    }).catch(function (err) { setStatus($("shtStatus"), errText(err), true); })
      .finally(function () { sht.running = false; $("shtGo").disabled = !sht.list.length; });
  });

  // ---------- offline ----------

  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(function () {});
})();
