Third-party files, copied unmodified from npm (only pdf-lib's trailing sourceMappingURL comment was removed,
because the .map file is not shipped). To update one, copy the same paths from the new npm version, bump the
version here, in README.md and in package.json (devDependencies used by the tests), and bump both CACHE and LIBS in sw.js
(vendor/ is served cache-first from LIBS, so without a new LIBS the old copy would keep being used).

| Path | npm package | Version | From | License |
| --- | --- | --- | --- | --- |
| vendor/ffmpeg/*.js | @ffmpeg/ffmpeg | 0.12.15 | dist/esm/{classes,const,errors,index,types,utils,worker}.js | MIT (licenses/ffmpeg-wasm.txt) |
| vendor/pdfjs/pdf.min.mjs, pdf.worker.min.mjs | pdfjs-dist | 6.5.438 | build/ | Apache-2.0 (licenses/pdfjs-dist.txt) |
| vendor/pdfjs/cmaps/, standard_fonts/, iccs/ | pdfjs-dist | 6.5.438 | cmaps/, standard_fonts/, iccs/ | see the LICENSE files in each |
| vendor/pdfjs/wasm/{openjpeg,jbig2,qcms_bg}.wasm | pdfjs-dist | 6.5.438 | wasm/ (without its quickjs files and no-wasm fallbacks) | see the LICENSE files there |
| vendor/pdf-lib.min.js | pdf-lib | 1.17.1 | dist/pdf-lib.min.js | MIT (licenses/pdf-lib.txt) |
| vendor/heic-to.js | heic-to | 1.6.7 | dist/iife/heic-to.js | LGPL-3.0 (licenses/heic-to.txt) |

ffmpeg's core (@ffmpeg/core 0.12.10, GPL-2.0-or-later, ~31 MB) is not copied: app.js loads it from jsDelivr
(FFMPEG_CORE) and keeps it in the Cache API (FFMPEG_CACHE). Change both together when updating it.
The ffmpeg wrapper must stay same-origin: it starts its worker from `new URL("./worker.js", import.meta.url)`.

SheetJS CE (xlsx 0.20.3, Apache-2.0) is not copied either: npm only has the outdated 0.18.5, so app.js loads
https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js (SHEETJS_URL), refuses it unless its SHA-384
matches SHEETJS_SHA384, and keeps it in the Cache API (SHEETJS_CACHE). CI downloads the same file, prints its
hash and fails if app.js pins another one. Change the three constants together when updating.
