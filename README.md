# 檔案轉換器

在瀏覽器裡轉圖片、影片、PDF、試算表。所有轉換都在你自己的手機或電腦上完成，檔案不會上傳到任何伺服器。

網址：https://kelvinlifu.github.io/file-converter/

用手機打開後加到主畫面就能像 APP 一樣使用。

- iPhone（Safari）：分享 →「加入主畫面」
- Android（Chrome）：⋮ →「加到主畫面」或「安裝應用程式」

## 可以轉什麼

- **圖片**：JPG、PNG、WebP、GIF、BMP、HEIC（iPhone 照片）轉成 JPG、PNG、WebP，可以調畫質和限制長邊尺寸。一次可以選很多張，轉完可以打包成 ZIP 下載。GIF 只取第一格。
- **影音**：MP4、MOV、WebM、MKV 等轉成 MP4、WebM、GIF，或抽出聲音存成 MP3。可以只轉其中一段。
- **PDF**：圖片合成 PDF（一張一頁，可調順序）、PDF 每頁轉成 JPG 或 PNG、多個 PDF 合併成一個。
- **試算表**：讀 Excel（xlsx、xlsm、xlsb、xls）、ODS、FODS、Numbers、CSV、TSV、JSON、HTML 表格、Excel 2003 XML、SYLK、DIF、DBF；轉成 xlsx、xls、xlsb、ods、fods、Excel 2003 XML（整本活頁簿），或 CSV、TSV、JSON、HTML、SYLK（一張工作表一個檔）。可以選其中一張工作表；CSV 預設加 BOM，Excel 打開中文不會亂碼；讀 CSV 時會自動分辨 UTF-8 和 Big5。DIF、DBF 只能讀不能存，因為存的時候中文會壞掉。

還不支援：Word、Excel、PowerPoint 和 PDF 互轉，有密碼的 PDF 和試算表。

## 要注意

- 第一次轉影片時，會從 jsDelivr 下載約 31 MB 的 ffmpeg 轉檔程式；第一次轉試算表時，會從 SheetJS 官方網站下載約 1 MB 的程式（下載後會核對檔案的雜湊值）。之後都存在這台裝置，不用再下載。下載的只有程式，你的檔案不會傳出去。
- 影片轉換用的是手機或電腦自己的運算，長影片在手機上會很久；轉 WebM 比 MP4 慢。
- 需要較新的瀏覽器（Chrome、Edge、Safari、Firefox 的近兩年版本）。

## 用到的開放原始碼

這些函式庫原封不動放在 `vendor/`（ffmpeg 的核心程式從 jsDelivr、SheetJS 從它的官方 CDN 載入，npm 上的 SheetJS 是停更的舊版），各自的授權見 `vendor/licenses/`：

| 函式庫 | 版本 | 用途 | 授權 |
| --- | --- | --- | --- |
| [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm)（@ffmpeg/ffmpeg） | 0.12.15 | 影音轉換的介面 | MIT |
| [@ffmpeg/core](https://github.com/ffmpegwasm/ffmpeg.wasm) | 0.12.10 | 影音轉換本體（FFmpeg、x264、LAME 等），從 jsDelivr 載入 | GPL-2.0-or-later |
| [PDF.js](https://github.com/mozilla/pdf.js)（pdfjs-dist） | 6.5.438 | PDF 轉圖片 | Apache-2.0 |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | 1.17.1 | 產生、合併 PDF | MIT |
| [heic-to](https://github.com/hoppergee/heic-to) | 1.6.7 | 讀 HEIC 照片（內含 libheif） | LGPL-3.0 |
| [SheetJS 社群版](https://sheetjs.com)（xlsx） | 0.20.3 | 試算表讀寫，從 cdn.sheetjs.com 載入 | Apache-2.0 |

@ffmpeg/core 是 GPL：這個網站沒有修改它，也沒有把它和自己的程式編譯在一起，只在執行時從 jsDelivr 載入；它的原始碼在上面的連結。heic-to 是 LGPL，同樣原封不動、可以直接換成別的版本。

本專案自己的程式碼：MIT，見 [LICENSE](LICENSE)。
