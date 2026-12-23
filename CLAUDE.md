# file-converter

檔案轉換器: converts images, video / audio and PDFs entirely in the browser; files never leave the device. A static PWA like currency-converter: no build, `package.json` is only for the tests. GitHub Pages publishes `main` to https://kelvinlifu.github.io/file-converter/. Not one of the personal apps (no hub, no SQLite, no PIN).

## Working with the user

- Reply in Traditional Chinese; UI text is Traditional Chinese.
- Open changes as a PR; merging publishes them (Pages redeploys `main`), so merge when the user says so.

## Files

- `index.html`: markup and CSS (four tabs: 圖片 / 影音 / PDF / 試算表).
- `app.js`: the page (one IIFE). `core.js`: pure helpers (names, page ranges, times, ffmpeg arguments, zip writer, pdf-lib calls), loaded as `window.FC` in the page and with `require` in node.
- `vendor/`: third-party libraries, unmodified; see `vendor/README.md` for versions, sources and licenses.
- `sw.js`: offline shell, network-first with a 3-second fallback (same as currency-converter). Bump `CACHE` when cached files change. `vendor/` is cache-first in its own cache `LIBS` (`file-converter-libs-<n>`): each library is downloaded the first time it is used and served from that cache from then on (HEIC alone is 0.8 MB compressed, so network-first downloaded it again on every use), and an app update keeps it. Updating a library means bumping `LIBS` too (a new `LIBS` starts empty); `activate` moved the copies that v12 and older kept in the app's cache into `file-converter-libs-1` once.

## Design

- Images: `createImageBitmap` first; HEIC that the browser can't read goes through `vendor/heic-to.js`; then an `<img>`. Drawn on a canvas (white background for JPG), long side capped by 長邊最多 and the area by 16.7 M pixels (iOS canvas limit), saved with `toBlob`; a browser that can't write the format (old Safari and WebP) is reported, not silently given PNG. A picture is decoded whole first (4 bytes a pixel), so on a phone (`PHONE`, by the user agent) one whose header (`FC.imageSize`: JPEG / PNG / GIF / WebP, read from the first 256 KB) says more than 120 M pixels is refused up front instead of closing the tab; HEIC and other formats aren't checked.
- Video: ffmpeg.wasm single-thread core (no COOP / COEP headers needed, so it works on GitHub Pages). The wrapper is vendored (its worker must be same-origin); the core comes from jsDelivr, is checked against `FFMPEG_SHA384` (the pinned npm tarball's files; a cached copy too, like SheetJS) and is stored with the Cache API (`file-converter-ffmpeg-core-<version>`). Bumping the core's version means new hashes: take them from the npm tarball that `package-lock.json` pins (`openssl dgst -sha384 -binary dist/esm/<file> | base64`). The picked file is mounted with WORKERFS (not copied into memory). Arguments are built by `FC.videoArgs`; 取消 terminates the worker. 取消 during the first download lets the download finish in the background (`vid.loading`), and the next 開始轉換 waits for it instead of fetching the core again; `vid.run` is bumped by every start and by 取消, so a cancelled run never writes to the page. When ffmpeg itself breaks off (`exec` rejects instead of returning an exit code, mostly out of memory on a big file), that instance is terminated and dropped, so the next try loads a fresh one from the cache instead of failing again.
- PDF: pdf-lib builds and merges (pictures are re-encoded as JPEG first so EXIF rotation and HEIC come out right); PDF.js renders pages to canvas for PDF 轉圖片.
- Spreadsheets (試算表 tab): SheetJS CE 0.20.3 from cdn.sheetjs.com, checked against `SHEETJS_SHA384` and cached (`file-converter-sheetjs-<version>`); helpers in `core.js` (`readWorkbook`, `writeSheets`, `SHEET_OUT`). Text inputs are decoded by `decodeText` (BOM, else UTF-8, else Big5). Whole-workbook formats keep every sheet; CSV / TSV / JSON / HTML / SYLK write one file per sheet. DIF and DBF are read only (SheetJS breaks Chinese when writing them). CSV gets a UTF-8 BOM unless unticked. Files are read with `cellNF` so each cell keeps its number format (a date, a percentage, `#,##0`) into the new file; JSON has no dates, so `writeSheets` gives a date cell as its shown text (`datesAsText`).
- The status lines are `aria-live`: a part that keeps changing (bytes downloaded, 轉換中 NN%) is written with `setCounting`, which puts it in an `aria-hidden` span, so a screen reader reads the words once instead of every number; `#vidBar` is a `progressbar` with `aria-valuenow`. A download whose size is unknown or compressed (content-length smaller than what is read) shows the bytes without a total, never past 100 %. Reading the one spreadsheet picked never clears a running batch's status, only what reading puts there (SheetJS's download, an old read error).
- While a run is going its button stays off, also when more files are picked meanwhile (`img.running`, `sht.running`, and one `pdfBusy` for the PDF tab's three modes, which share the results and the status line).
- Picked-file lists are rebuilt on every ↑ / ↓ / ✕ (`renderPicked`), so `refocus` puts the keyboard focus back on the moved file's button (or the next row's after a removal); each result's 下載 link is named 下載 + the file name. `errText` shows our own messages as they are and puts a plain Chinese line before any other (browser or library) message. A sheet read error from picking one file is cleared when the list changes.
- Several results get 全部打包下載 (a store-only zip from `FC.makeZip`) and, where `navigator.canShare` allows files, 分享.
- Look (Dec 2026, his pick 「A 夜空玻璃」, the same style as his 作品總覽 page and currency-converter): always dark, a deep-blue radial gradient, frosted-glass cards (`backdrop-filter`), the tool's own amber `#e0961a` for the icon, drop circle and selected options, `#ffc766` for accents, a white pill for the main button, system fonts only. iOS status bar style is `black`; `theme-color` and the manifest colours are `#0b1220`. An empty picked-file list or results list is `display: none` and an empty status line pulls up its gap (`margin-top: -14px`; it stays on the page because it is `aria-live`), so a card has no blank band under its button before anything happens (tested). Like currency-converter, buttons, tabs and the drop area get a hover look only under `@media (hover: hover)` (a mouse); the picked list's ↑ ↓ ✕ are 40 px like currency-converter's.
- The last tab opened is kept in `localStorage` (`file-converter-tab`). Nothing else is stored, and no file is sent anywhere.

## Testing

```bash
npm install --ignore-scripts   # once; Playwright's Chromium must be installed (npx playwright install chromium)
npm test
```

`test/core.test.mjs` checks `core.js` in node (pdf-lib from npm). The spreadsheet tests need SheetJS: CI downloads it and sets `SHEETJS_FILE`; locally set `SHEETJS_FILE` to a copy of `xlsx.full.min.js` or those tests are skipped. `test/app.test.mjs` serves the folder, opens it in Chromium with service workers blocked, answers jsDelivr's ffmpeg core from `node_modules/@ffmpeg/core`, aborts any other outside request (and fails if there was one), and drives every tab with the files in `test/fixtures/`.
