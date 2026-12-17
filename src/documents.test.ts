import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { ALLOWED_ROOTS_ENV } from "./checker.js";
import { checkDocument, documentErrorMessage, MAX_DOCUMENT_BYTES } from "./documents.js";

// Thai greeting written with escapes so this source file stays ASCII-only.
const THAI = "\u0E2A\u0E27\u0E31\u0E2A\u0E14\u0E35";
const CYRILLIC = String.fromCodePoint(0x0432);
const HAN = String.fromCodePoint(0x65e5);

type FixtureCell = string | number | boolean | null;

interface FixtureSheet {
  name: string;
  rows: FixtureCell[][];
}

function makeDocx(paragraphs: string[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  const body = paragraphs.map((text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`).join("");
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

function cellXml(cell: FixtureCell, address: string): string {
  if (cell === null) return `<c r="${address}"/>`;
  if (typeof cell === "string") {
    return `<c r="${address}" t="inlineStr"><is><t xml:space="preserve">${cell}</t></is></c>`;
  }
  if (typeof cell === "boolean") return `<c r="${address}" t="b"><v>${cell ? 1 : 0}</v></c>`;
  return `<c r="${address}"><v>${cell}</v></c>`;
}

function makeXlsx(sheets: FixtureSheet[]): Promise<Buffer> {
  const zip = new JSZip();
  const sheetOverrides = sheets
    .map(
      (_, index) =>
        `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheetOverrides}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  const sheetEntries = sheets
    .map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join("");
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEntries}</sheets></workbook>`,
  );
  const sheetRels = sheets
    .map(
      (_, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    )
    .join("");
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetRels}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf xfId="0"/></cellXfs></styleSheet>`,
  );
  for (const [sheetIndex, sheet] of sheets.entries()) {
    const rows = sheet.rows
      .map((row, rowIndex) => {
        const cells = row
          .map((cell, columnIndex) => cellXml(cell, `${String.fromCharCode(65 + columnIndex)}${rowIndex + 1}`))
          .join("");
        return `<row r="${rowIndex + 1}">${cells}</row>`;
      })
      .join("");
    zip.file(
      `xl/worksheets/sheet${sheetIndex + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
    );
  }
  return zip.generateAsync({ type: "nodebuffer" });
}

function makePdf(pages: string[]): Buffer {
  const objects: Array<string | null> = [];
  const add = (body: string): number => {
    objects.push(body);
    return objects.length;
  };
  add("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(null);
  const helveticaId = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds: number[] = [];
  for (const text of pages) {
    let contentStream: string;
    let fontResource: string;
    if (/^[\x20-\x7e]*$/.test(text)) {
      const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
      contentStream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
      fontResource = `/F1 ${helveticaId} 0 R`;
    } else {
      const cidByCodePoint = new Map<number, number>();
      const hexChunks: string[] = [];
      for (const char of Array.from(text)) {
        const codePoint = char.codePointAt(0);
        if (codePoint === undefined) continue;
        let cid = cidByCodePoint.get(codePoint);
        if (cid === undefined) {
          cid = cidByCodePoint.size + 1;
          cidByCodePoint.set(codePoint, cid);
        }
        hexChunks.push(cid.toString(16).toUpperCase().padStart(4, "0"));
      }
      const bfchar = Array.from(cidByCodePoint.entries())
        .map(
          ([codePoint, cid]) =>
            `<${cid.toString(16).toUpperCase().padStart(4, "0")}> <${codePoint.toString(16).toUpperCase().padStart(4, "0")}>`,
        )
        .join("\n");
      const cmap = [
        "/CIDInit /ProcSet findresource begin",
        "12 dict begin",
        "begincmap",
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
        "/CMapName /Adobe-Identity-UCS def",
        "/CMapType 2 def",
        "1 begincodespacerange",
        "<0000> <FFFF>",
        "endcodespacerange",
        `${cidByCodePoint.size} beginbfchar`,
        bfchar,
        "endbfchar",
        "endcmap",
        "CMapName currentdict /CMap defineresource pop",
        "end",
        "end",
      ].join("\n");
      const toUnicodeId = add(`<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream`);
      const descriptorId = add(
        "<< /Type /FontDescriptor /FontName /FixtureFont /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 1000 /Descent 0 /CapHeight 1000 /StemV 80 >>",
      );
      const cidFontId = add(
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /FixtureFont /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptorId} 0 R /DW 1000 >>`,
      );
      const type0Id = add(
        `<< /Type /Font /Subtype /Type0 /BaseFont /FixtureFont /Encoding /Identity-H /DescendantFonts [${cidFontId} 0 R] /ToUnicode ${toUnicodeId} 0 R >>`,
      );
      contentStream = `BT /F2 12 Tf 72 720 Td <${hexChunks.join("")}> Tj ET`;
      fontResource = `/F2 ${type0Id} 0 R`;
    }
    const contentId = add(`<< /Length ${Buffer.byteLength(contentStream)} >>\nstream\n${contentStream}\nendstream`);
    const pageId = add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << ${fontResource} >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [];
  for (let index = 0; index < objects.length; index++) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-doc-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("checkDocument flags DOCX text with a body location and honours ignoreScripts", async () => {
  await withTempDir(async (dir) => {
    const badFile = path.join(dir, "bad.docx");
    const cleanFile = path.join(dir, "clean.docx");
    await writeFile(badFile, await makeDocx([`Bad ${CYRILLIC} here`]));
    await writeFile(cleanFile, await makeDocx([`${THAI} ok`]));

    const clean = await checkDocument(cleanFile);
    assert.equal(clean.ok, true);
    assert.equal(clean.path, path.resolve(cleanFile));
    assert.equal(clean.format, "docx");
    assert.equal(clean.findingCount, 0);
    assert.equal(clean.truncated, false);
    assert.deepEqual(clean.findings, []);
    assert.deepEqual(clean.warnings, []);
    assert.ok(clean.characterCount > 0);

    const result = await checkDocument(badFile);
    assert.equal(result.ok, false);
    assert.equal(result.format, "docx");
    assert.equal(result.findingCount, 1);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.findings, [
      {
        index: 4,
        line: 1,
        column: 5,
        char: CYRILLIC,
        codePoint: "U+0432",
        script: "Cyrillic",
        // Mammoth ends each paragraph with a blank line, so the trailing newlines appear as spaces in context.
        context: `Bad [${CYRILLIC}] here  `,
        location: "body",
      },
    ]);

    const ignored = await checkDocument(badFile, { ignoreScripts: ["Cyrillic"] });
    assert.equal(ignored.ok, true);
    assert.equal(ignored.findingCount, 0);
    assert.deepEqual(ignored.findings, []);
  });
});

test("checkDocument flags XLSX cell text per sheet and converts non-string cell values", async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, "book.xlsx");
    await writeFile(
      file,
      await makeXlsx([
        {
          name: "Summary",
          rows: [
            ["Hello", 42, true, null],
            [null, "ok"],
          ],
        },
        {
          name: "Details",
          rows: [["First row"], [`Bad ${CYRILLIC}`]],
        },
      ]),
    );

    const result = await checkDocument(file);
    assert.equal(result.ok, false);
    assert.equal(result.format, "xlsx");
    assert.equal(result.findingCount, 1);
    assert.equal(result.truncated, false);
    assert.ok(result.characterCount > 0);
    assert.deepEqual(result.findings, [
      {
        index: 14,
        line: 2,
        column: 5,
        char: CYRILLIC,
        codePoint: "U+0432",
        script: "Cyrillic",
        context: `t row Bad [${CYRILLIC}]`,
        location: "Details",
      },
    ]);
  });
});

test("checkDocument aggregates findings across sheets, caps at maxFindings, and validates ignore_scripts", async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, "multi.xlsx");
    await writeFile(
      file,
      await makeXlsx([
        { name: "One", rows: [[CYRILLIC]] },
        { name: "Two", rows: [[`${HAN}${HAN}`]] },
      ]),
    );

    const capped = await checkDocument(file, { maxFindings: 2 });
    assert.equal(capped.findingCount, 3);
    assert.equal(capped.findings.length, 2);
    assert.equal(capped.truncated, true);
    assert.deepEqual(
      capped.findings.map((finding) => ({ location: finding.location, script: finding.script, column: finding.column })),
      [
        { location: "One", script: "Cyrillic", column: 1 },
        { location: "Two", script: "Han (CJK)", column: 1 },
      ],
    );

    const all = await checkDocument(file, { maxFindings: 10 });
    assert.equal(all.findingCount, 3);
    assert.equal(all.findings.length, 3);
    assert.equal(all.truncated, false);

    const ignored = await checkDocument(file, { ignoreScripts: ["Cyrillic", "Han (CJK)"] });
    assert.equal(ignored.ok, true);
    assert.equal(ignored.findingCount, 0);
    assert.deepEqual(ignored.findings, []);

    await assert.rejects(
      () => checkDocument(file, { ignoreScripts: ["Cyrilic"] }),
      /Unknown script name in ignore_scripts: "Cyrilic"/,
    );
  });
});

test("checkDocument extracts PDF pages with page locations and handles clean PDFs", async () => {
  await withTempDir(async (dir) => {
    const cleanFile = path.join(dir, "clean.pdf");
    await writeFile(cleanFile, makePdf(["Hello clean PDF"]));
    const clean = await checkDocument(cleanFile);
    assert.equal(clean.ok, true);
    assert.equal(clean.format, "pdf");
    assert.equal(clean.findingCount, 0);
    assert.equal(clean.truncated, false);
    assert.deepEqual(clean.warnings, []);
    assert.ok(clean.characterCount > 0);

    const badFile = path.join(dir, "bad.pdf");
    await writeFile(badFile, makePdf(["Hello page one", `Bad ${CYRILLIC} end`]));
    const result = await checkDocument(badFile);
    assert.equal(result.ok, false);
    assert.equal(result.format, "pdf");
    assert.equal(result.findingCount, 1);
    assert.equal(result.truncated, false);
    assert.ok(result.characterCount >= Array.from(`Bad ${CYRILLIC} end`).length);
    assert.deepEqual(result.findings, [
      {
        index: 4,
        line: 1,
        column: 5,
        char: CYRILLIC,
        codePoint: "U+0432",
        script: "Cyrillic",
        context: `Bad [${CYRILLIC}] end`,
        location: "page 2",
      },
    ]);

    const ignored = await checkDocument(badFile, { ignoreScripts: ["Cyrillic"] });
    assert.equal(ignored.ok, true);
    assert.equal(ignored.findingCount, 0);
  });
});

test("checkDocument warns about text-less PDF pages and empty non-PDF documents", async () => {
  await withTempDir(async (dir) => {
    const pdfFile = path.join(dir, "image-only.pdf");
    await writeFile(pdfFile, makePdf(["", "   ", "Clean page"]));
    const pdf = await checkDocument(pdfFile);
    assert.equal(pdf.ok, true);
    assert.equal(pdf.format, "pdf");
    assert.equal(pdf.findingCount, 0);
    assert.ok(pdf.characterCount > 0);
    assert.deepEqual(pdf.warnings, [
      "No text layer found on page 1; the page may be scanned or image-only and was not OCR'd.",
      "No text layer found on page 2; the page may be scanned or image-only and was not OCR'd.",
    ]);

    const xlsxFile = path.join(dir, "empty.xlsx");
    await writeFile(xlsxFile, await makeXlsx([{ name: "Empty", rows: [] }]));
    const xlsx = await checkDocument(xlsxFile);
    assert.equal(xlsx.ok, true);
    assert.equal(xlsx.format, "xlsx");
    assert.equal(xlsx.characterCount, 0);
    assert.deepEqual(xlsx.findings, []);
    assert.deepEqual(xlsx.warnings, ["No text was extracted from the document; it may be empty."]);
  });
});

test("checkDocument supports uppercase extensions and rejects invalid paths, extensions, and oversized files", async () => {
  await withTempDir(async (dir) => {
    const upper = path.join(dir, "UPPER.DOCX");
    await writeFile(upper, await makeDocx(["Clean"]));
    const result = await checkDocument(upper);
    assert.equal(result.format, "docx");
    assert.equal(result.ok, true);

    const textFile = path.join(dir, "notes.txt");
    await writeFile(textFile, "plain text", "utf8");
    await assert.rejects(() => checkDocument(textFile), /Unsupported document extension: \.txt/);

    const noExtension = path.join(dir, "noext");
    await writeFile(noExtension, "plain text", "utf8");
    await assert.rejects(() => checkDocument(noExtension), /Unsupported document extension: \(none\)/);

    await assert.rejects(() => checkDocument("   "), /path must not be empty/);
    await assert.rejects(() => checkDocument(path.join(dir, "missing.pdf")), /File not found/);

    const directory = path.join(dir, "folder.docx");
    await mkdir(directory);
    await assert.rejects(() => checkDocument(directory), /Not a file/);

    const huge = path.join(dir, "huge.pdf");
    await writeFile(huge, "");
    await truncate(huge, MAX_DOCUMENT_BYTES + 1);
    await assert.rejects(() => checkDocument(huge), /Document is too large/);
  });
});

test("checkDocument honours ALLOWED_ROOTS_ENV", async () => {
  await withTempDir(async (dir) => {
    const inside = path.join(dir, "inside");
    const outside = path.join(dir, "outside");
    await mkdir(inside);
    await mkdir(outside);
    const insideFile = path.join(inside, "ok.docx");
    const outsideFile = path.join(outside, "bad.docx");
    await writeFile(insideFile, await makeDocx([`${THAI} ok`]));
    await writeFile(outsideFile, await makeDocx([CYRILLIC]));
    const previous = process.env[ALLOWED_ROOTS_ENV];
    process.env[ALLOWED_ROOTS_ENV] = inside;
    try {
      const allowed = await checkDocument(insideFile);
      assert.equal(allowed.ok, true);
      await assert.rejects(
        () => checkDocument(outsideFile),
        /outside THAI_CHECK_ALLOWED_ROOTS/,
      );
    } finally {
      if (previous === undefined) delete process.env[ALLOWED_ROOTS_ENV];
      else process.env[ALLOWED_ROOTS_ENV] = previous;
    }
  });
});

test("checkDocument wraps malformed documents with format-specific errors and documentErrorMessage handles both branches", async () => {
  await withTempDir(async (dir) => {
    for (const extension of [".docx", ".xlsx", ".pdf"]) {
      const file = path.join(dir, `broken${extension}`);
      await writeFile(file, "not a real document", "utf8");
      await assert.rejects(
        () => checkDocument(file),
        new RegExp(`Failed to read ${extension.slice(1).toUpperCase()} document: `),
      );
    }
  });
  assert.equal(documentErrorMessage(new Error("boom")), "boom");
  assert.equal(documentErrorMessage("plain failure"), "plain failure");
});
