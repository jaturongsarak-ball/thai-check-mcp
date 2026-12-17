import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Sheet } from "read-excel-file/node";
import {
  assertPathAllowed,
  checkText,
  MAX_FINDINGS_LIMIT,
  resolveMaxFindings,
  type Finding,
} from "./checker.js";

export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

export type DocumentFormat = "docx" | "xlsx" | "pdf";

const FORMAT_BY_EXTENSION: Readonly<Record<string, DocumentFormat>> = {
  ".docx": "docx",
  ".xlsx": "xlsx",
  ".pdf": "pdf",
};

export interface DocumentFinding extends Finding {
  location: string;
}

export interface DocumentCheckOptions {
  maxFindings?: number;
  ignoreScripts?: readonly string[];
}

export interface DocumentCheckResult {
  ok: boolean;
  path: string;
  format: DocumentFormat;
  characterCount: number;
  findingCount: number;
  truncated: boolean;
  findings: DocumentFinding[];
  warnings: string[];
}

interface DocumentSegment {
  location: string;
  text: string;
}

function sheetDataToText(data: Sheet["data"]): string {
  return data
    .map((row) => row.map((cell) => (cell == null ? "" : String(cell))).join("\t"))
    .join("\n");
}

async function extractDocx(buffer: Buffer): Promise<DocumentSegment[]> {
  const { default: mammoth } = await import("mammoth");
  const result = await mammoth.extractRawText({ buffer });
  return [{ location: "body", text: result.value }];
}

async function extractXlsx(buffer: Buffer): Promise<DocumentSegment[]> {
  const { default: readExcelFile } = await import("read-excel-file/node");
  const sheets = await readExcelFile(buffer);
  return sheets.map((sheet) => ({ location: sheet.sheet, text: sheetDataToText(sheet.data) }));
}

async function extractPdf(buffer: Buffer): Promise<DocumentSegment[]> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
  try {
    const { text } = await extractText(pdf, { mergePages: false });
    return text.map((pageText, index) => ({ location: `page ${index + 1}`, text: pageText }));
  } finally {
    await pdf.loadingTask.destroy();
  }
}

const EXTRACTORS: Readonly<Record<DocumentFormat, (buffer: Buffer) => Promise<DocumentSegment[]>>> = {
  docx: extractDocx,
  xlsx: extractXlsx,
  pdf: extractPdf,
};

export function documentErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function extractSegments(format: DocumentFormat, buffer: Buffer): Promise<DocumentSegment[]> {
  try {
    return await EXTRACTORS[format](buffer);
  } catch (error) {
    throw new Error(`Failed to read ${format.toUpperCase()} document: ${documentErrorMessage(error)}`);
  }
}

export async function checkDocument(filePath: string, options: DocumentCheckOptions = {}): Promise<DocumentCheckResult> {
  if (!filePath || !filePath.trim()) throw new Error("path must not be empty");
  const extension = path.extname(filePath).toLowerCase();
  const format = FORMAT_BY_EXTENSION[extension];
  if (!format) {
    throw new Error(
      `Unsupported document extension: ${extension || "(none)"}. Supported extensions: .docx, .xlsx, .pdf`,
    );
  }
  const resolved = path.resolve(process.cwd(), filePath);
  assertPathAllowed(resolved);
  const info = await stat(resolved).catch(() => undefined);
  if (!info) throw new Error(`File not found: ${resolved}`);
  if (!info.isFile()) throw new Error(`Not a file: ${resolved}`);
  if (info.size > MAX_DOCUMENT_BYTES) {
    throw new Error(`Document is too large (${info.size} bytes). Limit is ${MAX_DOCUMENT_BYTES} bytes.`);
  }

  const buffer = await readFile(resolved);
  const segments = await extractSegments(format, buffer);
  const maxFindings = resolveMaxFindings(options.maxFindings);
  const findings: DocumentFinding[] = [];
  const warnings: string[] = [];
  let characterCount = 0;
  let findingCount = 0;
  let hasReadableText = false;
  for (const segment of segments) {
    const result = checkText(segment.text, {
      maxFindings: MAX_FINDINGS_LIMIT,
      ignoreScripts: options.ignoreScripts,
    });
    characterCount += result.characterCount;
    findingCount += result.findingCount;
    if (segment.text.trim().length > 0) {
      hasReadableText = true;
    } else if (format === "pdf") {
      warnings.push(
        `No text layer found on ${segment.location}; the page may be scanned or image-only and was not OCR'd.`,
      );
    }
    for (const finding of result.findings) {
      if (findings.length < maxFindings) findings.push({ ...finding, location: segment.location });
    }
  }
  if (format !== "pdf" && !hasReadableText) {
    warnings.push("No text was extracted from the document; it may be empty.");
  }

  return {
    ok: findingCount === 0,
    path: resolved,
    format,
    characterCount,
    findingCount,
    truncated: findingCount > findings.length,
    findings,
    warnings,
  };
}
