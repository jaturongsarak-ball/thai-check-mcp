# thai-check MCP (ฉบับภาษาไทย)

[![CI](https://github.com/jaturongsarak-ball/thai-check-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/jaturongsarak-ball/thai-check-mcp/actions/workflows/ci.yml)

ฉบับภาษาอังกฤษ: [README.md](README.md)

MCP server แบบ local (stdio) สำหรับตรวจหาอักขระนอกเหนือจากอักษรไทย ASCII และเครื่องหมายวรรคตอนทั่วไปในข้อความและไฟล์ข้อความ โดยรายงานแต่ละจุดที่พบพร้อมบรรทัด คอลัมน์ code point ชื่อ script และข้อความรอบ ๆ

## เครื่องมือ (Tools)

### `check_text`

อินพุต: `{ text: string, max_findings?: number, skip_code?: boolean, ignore_scripts?: string[] }`

ผลลัพธ์เป็น JSON ที่มี `ok`, `characterCount`, `findingCount`, `truncated` และ `findings`

### `check_file`

อินพุต: `{ path: string, max_findings?: number, skip_code?: boolean, ignore_scripts?: string[] }`

อ่านไฟล์ข้อความ UTF-8 ขนาดไม่เกิน 1 MiB path แบบ relative จะอ้างอิงจาก working directory ของ server ผลลัพธ์เป็น JSON แบบเดียวกับ `check_text` บวกฟิลด์ `path`

### `check_folder`

อินพุต: `{ path?: string, extensions?: string[], exclude?: string[], max_findings?: number, max_files?: number, skip_code?: boolean, ignore_scripts?: string[] }`

สแกนโฟลเดอร์แบบ recursive (ค่าเริ่มต้น `.`) เพื่อหาไฟล์ที่มีนามสกุลอยู่ใน `extensions` (ค่าเริ่มต้น: นามสกุลข้อความและโค้ดที่พบบ่อย เช่น `.md`, `.txt`, `.json`, `.ts`, `.tsx`, `.js`, `.py`, `.yml`, `.html`, `.css`)

- ข้ามโฟลเดอร์: `.git`, `node_modules`, `dist`, `build`, `coverage`, `vendor`, `.next`, `.nuxt`, `.turbo`, `.cache`, `.venv`, `venv`, `__pycache__`
- ข้าม path ที่ตรงกับ glob ใน `exclude` โดย `*` และ `?` จับคู่ภายในหนึ่ง path segment ส่วน `**` จับคู่ข้าม segment; pattern ที่ไม่มี `/` จะจับคู่ชื่อไฟล์หรือชื่อโฟลเดอร์ที่ความลึกใดก็ได้ ส่วน pattern ที่มี `/` จะจับคู่กับ path ที่สัมพันธ์กับ root ที่สแกน การจับคู่ไม่สนตัวพิมพ์เล็ก-ใหญ่ และ pattern ที่ลงท้ายด้วย `/` หรือ `/**` ใช้ระบุโฟลเดอร์ได้ (เช่น `generated/`, `docs/nested/**`)
- ข้ามไฟล์ที่มีขนาดเกิน 1 MiB และไฟล์ไบนารี (ไฟล์ที่มีไบต์ NUL ภายใน 8000 ไบต์แรก)
- หยุดหลังตรวจไฟล์ candidate ครบ `max_files` ไฟล์ (1-5000 ค่าเริ่มต้น 1000) และตั้งค่า `truncated` เป็น true เมื่อถึงขีดจำกัด
- คืน error เมื่ออ่านโฟลเดอร์เป้าหมายไม่ได้ ส่วนโฟลเดอร์ย่อยที่อ่านไม่ได้จะถูกนับใน `skippedDirectories` และถูกข้ามไป

ผลลัพธ์เป็น JSON ที่มี `ok`, `root`, `scannedFiles`, `skippedFiles`, `skippedDirectories`, `filesWithFindings`, `truncated` และ `files` โดยแต่ละรายการใน `files` คือไฟล์ที่มี finding ในรูปแบบ `{ path (relative กับ root, ใช้ forward slash), findingCount, truncated, findings }`

### `list_scripts`

ไม่รับอินพุต คืนค่า `{ scripts: [{ name, exampleChar, codePoint }] }` ซึ่งเป็นรายชื่อ script ทั้งหมดที่ finding รายงานได้ รวมถึง `Other` พร้อมตัวอย่างอักขระหนึ่งตัวต่อ script ใช้ชื่อเหล่านี้แบบตรงตัวใน `ignore_scripts`

## รูปแบบผลลัพธ์ (Outputs)

ทุก tool ประกาศ `outputSchema` อธิบายผลลัพธ์ของตัวเอง การเรียกที่สำเร็จจะคืนผลลัพธ์สองครั้ง: เป็น JSON แบบ pretty-printed ใน `content` (text) และเป็นออบเจกต์แบบ structured ใน `structuredContent` ที่ตรงกับ schema การเรียกที่ล้มเหลวจะตั้ง `isError: true` และคืน `{ ok: false, error: "..." }` เป็นข้อความโดยไม่มี `structuredContent`

## ฟิลด์ของ finding

แต่ละรายการใน `findings` มี `index` (ตำแหน่ง code point แบบเริ่มที่ 0 ในข้อความ), `line` และ `column` (เริ่มที่ 1 นับเป็น Unicode code point), `char`, `codePoint`, `script` และ `context` เนื่องจากคอลัมน์นับเป็น code point สระและวรรณยุกต์ไทยจึงนับแยกเป็นคนละ code point ตัวเลขคอลัมน์ใน editor อาจต่างกันเล็กน้อย finding นับตามจำนวนอักขระ คำต่างประเทศยาว 6 อักขระจะได้ 6 findings

## ตัวเลือก (Options)

- `max_findings`: 1 ถึง 500 ค่าเริ่มต้น 50 (ต่อข้อความหรือต่อไฟล์) ถ้ามี finding มากกว่านี้ รายการจะถูกตัดและ `truncated` เป็น true สำหรับเอกสารยาวที่มี finding เยอะ ควรเพิ่มค่าเข้าใกล้ 500 เพื่อไม่ให้ถูกตัด
- `skip_code`: เมื่อเป็น true จะข้ามโค้ดใน Markdown: fenced code block (backtick หรือ tilde ตั้งแต่ 3 ตัวขึ้นไป), indented code block (ช่องว่าง 4 ตัวหรือ tab ที่ต้นเอกสารหรือหลังบรรทัดว่าง) และ inline code span (ระดับบรรทัด จับคู่ backtick ที่ยาวเท่ากัน; run ที่จับคู่ไม่ได้จะถือเป็นข้อความปกติ) การทำงานนี้ประมาณ CommonMark และไม่ได้จัดการกรณีพิเศษของ code block ที่ซ้อนใน list หรือ blockquote
- `ignore_scripts`: อาร์เรย์ชื่อ script ที่ต้องการข้าม ต้องมาจาก `list_scripts` (เช่น `["Cyrillic", "Han (CJK)"]`) การจับคู่ไม่สนตัวพิมพ์เล็ก-ใหญ่ ชื่อที่ไม่รู้จักจะถูกปฏิเสธพร้อม error ที่แสดงรายชื่อที่ถูกต้อง เพื่อไม่ให้การพิมพ์ผิดปิดการตรวจเงียบ ๆ
- `exclude` (ใช้กับ `check_folder` เท่านั้น): pattern glob สำหรับ path ที่จะข้าม อธิบายไว้ด้านบน

## Ignore markers

ข้อความและไฟล์สามารถข้าม finding ได้ด้วย marker แบบ HTML comment:

- `<!-- thai-check-ignore-next-line -->` ในบรรทัดหนึ่งจะข้าม finding ในบรรทัดถัดไป
- `<!-- thai-check-ignore-file -->` ที่ตำแหน่งใดก็ได้ในข้อความจะข้ามทั้งข้อความหรือทั้งไฟล์

marker ยอมให้มีช่องว่างภายใน delimiter ของ comment ได้ marker เป็นคำสั่งแบบ plain text ไม่ใช่เนื้อหาที่แสดงผล ควรใช้เฉพาะกับการอ้างอิงหรืออัญเชิญข้อความต่างประเทศโดยตั้งใจเท่านั้น

## ความปลอดภัยและ allowed roots

โดยค่าเริ่มต้น `check_file` และ `check_folder` อ่านไฟล์ UTF-8 ใดก็ได้ที่ผู้ใช้ OS ปัจจุบันอ่านได้ รวมถึง absolute path นอก working directory ผล finding มี `context` excerpt สั้น ๆ รอบอักขระที่ถูก flag

ถ้าต้องการจำกัดว่า server จะรับ path ไหนบ้าง ให้ตั้ง environment variable `THAI_CHECK_ALLOWED_ROOTS` เป็น root หนึ่งรายการหรือมากกว่า คั่นด้วย platform path delimiter (`;` บน Windows, `:` บน POSIX) เมื่อตั้งค่าแล้ว path ใดที่อยู่นอก root เหล่านั้นจะถูกปฏิเสธพร้อม error ก่อนแตะ filesystem ส่วน relative path ยังอ้างอิงจาก working directory ของ server ตัวอย่าง config ของ OpenCode:

```jsonc
"environment": {
  "THAI_CHECK_ALLOWED_ROOTS": "C:\\path\\to\\allowed-root"
}
```

## อักขระที่อนุญาต

- อักษรไทย (U+0E00-U+0E7F)
- ASCII (U+0000-U+007F)
- เครื่องหมายวรรคตอนทั่วไปที่ระบุใน `ALLOWED_PUNCTUATION` (ขีดเส้น, curly quote, bullet, ellipsis, ลูกศร, no-break space)

อักขระอื่นทั้งหมดจะถูกรายงานเป็น finding โดยระบุชื่อ script (เช่น Cyrillic, Han (CJK), Hangul, Arabic, Greek, Hiragana, Katakana) หรือ `Other` เมื่อไม่รู้จัก ซึ่งรวมถึง emoji, symbol และอักขระ format ที่มองไม่เห็น เช่น zero-width space; ถ้าตั้งใจใช้ ให้ใช้ ignore markers หรือ `ignore_scripts` (เช่น `["Symbol", "Punctuation/Format"]`)

## การพัฒนา (Development)

ต้องใช้ Node.js 20 ขึ้นไป

```sh
npm install
npm run build
npm run typecheck
npm test
npm run test:coverage
```

CI รัน typecheck, tests และ coverage บน Ubuntu และ Windows กับ Node.js 20 และ 24

ชุดทดสอบครอบคลุม 100% ทั้ง lines, branches และ functions ควรรักษาระดับนี้ไว้เมื่อแก้โค้ด โดยใช้พารามิเตอร์ `FolderReader` แบบ injectable ของ `checkFolder` หรือ helper ที่ export จาก `server.ts` และ `entry.ts` แทนการปิด coverage

## การใช้งานกับ OpenCode

clone repository แล้วรัน `npm ci` และ `npm run build` จากนั้นเพิ่ม server ใน `opencode.jsonc` ระดับ global (หรือผ่าน `opencode mcp add`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "thai_check": {
        "type": "local",
        "command": ["node", "C:\\path\\to\\thai-check-mcp\\dist\\index.js"],
        "cwd": "C:\\path\\to\\thai-check-mcp"
      }
    }
  }
}
```

บน macOS หรือ Linux ให้ใช้ POSIX path แทน เช่น `"command": ["node", "/path/to/thai-check-mcp/dist/index.js"]` และ `"cwd": "/path/to/thai-check-mcp"`

หลังเชื่อมต่อแล้ว OpenCode จะแสดง tools เป็น `thai_check_check_text`, `thai_check_check_file`, `thai_check_check_folder` และ `thai_check_list_scripts`

## สัญญาอนุญาต

MIT
