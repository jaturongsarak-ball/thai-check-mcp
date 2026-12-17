# thai-check MCP (ฉบับภาษาไทย)

MCP server แบบ local (stdio) สำหรับตรวจหาอักขระนอกเหนือจากอักษรไทย ASCII และเครื่องหมายวรรคตอนทั่วไปในข้อความและไฟล์ข้อความ โดยรายงานผลเป็นบรรทัด คอลัมน์ code point ชื่อ script และข้อความรอบ ๆ

## เครื่องมือ (Tools)

- `check_text` — ตรวจข้อความ รับ `{ text, max_findings?, skip_code?, ignore_scripts? }`
- `check_file` — ตรวจไฟล์ข้อความ UTF-8 (ไม่เกิน 1 MiB) รับ `{ path, max_findings?, skip_code?, ignore_scripts? }`
- `check_folder` — สแกนโฟลเดอร์แบบ recursive รับ `{ path?, extensions?, exclude?, max_findings?, max_files?, skip_code?, ignore_scripts? }`
- `list_scripts` — แสดงรายชื่อ script ที่ถูกต้องทั้งหมดพร้อมตัวอย่าง ใช้ก่อนส่งค่าใน `ignore_scripts`

## ตัวเลือกที่ใช้บ่อย

- `max_findings` — 1 ถึง 500 ค่าเริ่มต้น 50 (ต่อข้อความหรือต่อไฟล์)
- `skip_code` — ตั้งเป็น `true` สำหรับ Markdown เพื่อข้าม fenced code block, indented code block และ inline code
- `ignore_scripts` — รายชื่อ script ที่ต้องการข้าม ต้องเป็นชื่อจาก `list_scripts` เท่านั้น
- `exclude` — glob pattern สำหรับข้ามไฟล์หรือโฟลเดอร์ใน `check_folder`

## ตัวอย่างการใช้งาน

```text
ใช้ thai_check.check_folder ตรวจโฟลเดอร์ docs ด้วย skip_code: true และ exclude: ["generated"]
```

## การติดตั้งใน OpenCode

เพิ่มรายการ `thai_check` ใน `mcp.servers` ของ `opencode.jsonc` ชี้ไปที่ `dist/index.js` แล้วรีโหลดการตั้งค่า

## การพัฒนา

ต้องใช้ Node.js 20 ขึ้นไป รายละเอียดเพิ่มเติมดูได้จาก `README.md`

หมายเหตุ: ตัวตรวจนี้ตรวจเฉพาะอักขระนอกชุดที่อนุญาต ไม่ได้ตรวจไวยากรณ์หรือคำผิดภาษาไทย

## สัญญาอนุญาต

MIT
