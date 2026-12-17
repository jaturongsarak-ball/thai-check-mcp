import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export const DEFAULT_MAX_FINDINGS = 50;
export const MAX_FINDINGS_LIMIT = 500;
export const MAX_FILE_BYTES = 1024 * 1024;
export const DEFAULT_MAX_FILES = 1000;
export const MAX_FILES_LIMIT = 5000;
export const ALLOWED_ROOTS_ENV = "THAI_CHECK_ALLOWED_ROOTS";
export const IGNORE_NEXT_LINE_MARKER = "<!-- thai-check-ignore-next-line -->";
export const IGNORE_FILE_MARKER = "<!-- thai-check-ignore-file -->";
const IGNORE_NEXT_LINE_PATTERN = /<!--\s*thai-check-ignore-next-line\s*-->/;
const IGNORE_FILE_PATTERN = /<!--\s*thai-check-ignore-file\s*-->/;
const CONTEXT_RADIUS = 10;

/** File extensions scanned by checkFolder when the caller does not pass extensions. */
export const DEFAULT_EXTENSIONS: readonly string[] = [
  ".md",
  ".mdx",
  ".txt",
  ".json",
  ".jsonc",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".yml",
  ".yaml",
  ".html",
  ".css",
  ".sql",
  ".sh",
  ".ps1",
];

/** Directory names skipped by checkFolder. */
export const SKIP_DIRECTORIES: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  "vendor",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
]);

/** Punctuation that is allowed in Thai prose besides Thai script and ASCII. */
export const ALLOWED_PUNCTUATION: ReadonlySet<number> = new Set([
  0x00a0, // no-break space
  0x2013, // en dash
  0x2014, // em dash
  0x2018, // left single quotation mark
  0x2019, // right single quotation mark
  0x201c, // left double quotation mark
  0x201d, // right double quotation mark
  0x2022, // bullet
  0x2026, // horizontal ellipsis
  0x2190, // leftwards arrow
  0x2191, // upwards arrow
  0x2192, // rightwards arrow
  0x2193, // downwards arrow
  0x2194, // left right arrow
  0x2195, // up down arrow
]);

interface ScriptRange {
  readonly from: number;
  readonly to: number;
  readonly name: string;
}

const SCRIPT_RANGES: readonly ScriptRange[] = [
  { from: 0x00c0, to: 0x024f, name: "Latin (extended)" },
  { from: 0x0370, to: 0x03ff, name: "Greek" },
  { from: 0x0400, to: 0x052f, name: "Cyrillic" },
  { from: 0x0530, to: 0x058f, name: "Armenian" },
  { from: 0x0590, to: 0x05ff, name: "Hebrew" },
  { from: 0x0600, to: 0x06ff, name: "Arabic" },
  { from: 0x0700, to: 0x074f, name: "Syriac" },
  { from: 0x0750, to: 0x077f, name: "Arabic" },
  { from: 0x0780, to: 0x07bf, name: "Thaana" },
  { from: 0x08a0, to: 0x08ff, name: "Arabic" },
  { from: 0x0900, to: 0x097f, name: "Devanagari" },
  { from: 0x0980, to: 0x09ff, name: "Bengali" },
  { from: 0x0e80, to: 0x0eff, name: "Lao" },
  { from: 0x0f00, to: 0x0fff, name: "Tibetan" },
  { from: 0x1000, to: 0x109f, name: "Myanmar" },
  { from: 0x10a0, to: 0x10ff, name: "Georgian" },
  { from: 0x1100, to: 0x11ff, name: "Hangul" },
  { from: 0x1780, to: 0x17ff, name: "Khmer" },
  { from: 0x1e00, to: 0x1eff, name: "Latin (extended)" },
  { from: 0x1f00, to: 0x1fff, name: "Greek" },
  { from: 0x2000, to: 0x206f, name: "Punctuation/Format" },
  { from: 0x2100, to: 0x27bf, name: "Symbol" },
  { from: 0x2e80, to: 0x2fdf, name: "Han (CJK)" },
  { from: 0x3000, to: 0x303f, name: "CJK punctuation" },
  { from: 0x3040, to: 0x309f, name: "Hiragana" },
  { from: 0x30a0, to: 0x30ff, name: "Katakana" },
  { from: 0x3100, to: 0x312f, name: "Bopomofo" },
  { from: 0x3130, to: 0x318f, name: "Hangul" },
  { from: 0x31a0, to: 0x31bf, name: "Bopomofo" },
  { from: 0x31f0, to: 0x31ff, name: "Katakana" },
  { from: 0x3400, to: 0x4dbf, name: "Han (CJK)" },
  { from: 0x4e00, to: 0x9fff, name: "Han (CJK)" },
  { from: 0xac00, to: 0xd7af, name: "Hangul" },
  { from: 0xf900, to: 0xfaff, name: "Han (CJK)" },
  { from: 0xfb50, to: 0xfdff, name: "Arabic" },
  { from: 0xfe00, to: 0xfe0f, name: "Variation selector" },
  { from: 0xfe30, to: 0xfe4f, name: "CJK punctuation" },
  { from: 0xfe70, to: 0xfeff, name: "Arabic" },
  { from: 0xffa0, to: 0xffdc, name: "Hangul" },
  { from: 0xff00, to: 0xffef, name: "Fullwidth forms" },
  { from: 0x1f000, to: 0x1faff, name: "Emoji/Symbol" },
  { from: 0x20000, to: 0x323af, name: "Han (CJK)" },
];

/** One representative code point for every script name that findings can report. */
const SCRIPT_SAMPLES: readonly { readonly name: string; readonly codePoint: number }[] = [
  { name: "Latin (extended)", codePoint: 0x00e9 },
  { name: "Greek", codePoint: 0x03b1 },
  { name: "Cyrillic", codePoint: 0x0432 },
  { name: "Armenian", codePoint: 0x0531 },
  { name: "Hebrew", codePoint: 0x05d0 },
  { name: "Arabic", codePoint: 0x0642 },
  { name: "Syriac", codePoint: 0x0710 },
  { name: "Thaana", codePoint: 0x0780 },
  { name: "Devanagari", codePoint: 0x0905 },
  { name: "Bengali", codePoint: 0x0985 },
  { name: "Lao", codePoint: 0x0e81 },
  { name: "Tibetan", codePoint: 0x0f40 },
  { name: "Myanmar", codePoint: 0x1000 },
  { name: "Georgian", codePoint: 0x10d0 },
  { name: "Hangul", codePoint: 0xac00 },
  { name: "Khmer", codePoint: 0x1780 },
  { name: "Punctuation/Format", codePoint: 0x2010 },
  { name: "Symbol", codePoint: 0x2605 },
  { name: "Han (CJK)", codePoint: 0x65e5 },
  { name: "CJK punctuation", codePoint: 0x3001 },
  { name: "Hiragana", codePoint: 0x3042 },
  { name: "Katakana", codePoint: 0x30a2 },
  { name: "Bopomofo", codePoint: 0x3105 },
  { name: "Variation selector", codePoint: 0xfe0f },
  { name: "Fullwidth forms", codePoint: 0xff21 },
  { name: "Emoji/Symbol", codePoint: 0x1f600 },
  { name: "Other", codePoint: 0x00aa },
];

export function isAllowedCodePoint(codePoint: number): boolean {
  if (codePoint >= 0x0000 && codePoint <= 0x007f) return true;
  if (codePoint >= 0x0e00 && codePoint <= 0x0e7f) return true;
  return ALLOWED_PUNCTUATION.has(codePoint);
}

export function classifyScript(codePoint: number): string {
  for (const range of SCRIPT_RANGES) {
    if (codePoint >= range.from && codePoint <= range.to) return range.name;
  }
  return "Other";
}

export function formatCodePoint(codePoint: number): string {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
}

export interface ScriptInfo {
  name: string;
  exampleChar: string;
  codePoint: string;
}

export interface ScriptListResult {
  scripts: ScriptInfo[];
}

export function listScripts(): ScriptListResult {
  return {
    scripts: SCRIPT_SAMPLES.map((sample) => ({
      name: sample.name,
      exampleChar: String.fromCodePoint(sample.codePoint),
      codePoint: formatCodePoint(sample.codePoint),
    })),
  };
}

export interface Finding {
  index: number;
  line: number;
  column: number;
  char: string;
  codePoint: string;
  script: string;
  context: string;
}

export interface CheckOptions {
  maxFindings?: number;
  skipCode?: boolean;
  ignoreScripts?: readonly string[];
}

export interface CheckResult {
  ok: boolean;
  characterCount: number;
  findingCount: number;
  truncated: boolean;
  findings: Finding[];
}

export interface FileCheckResult extends CheckResult {
  path: string;
}

export interface FolderFileResult {
  path: string;
  findingCount: number;
  truncated: boolean;
  findings: Finding[];
}

export interface FolderCheckResult {
  ok: boolean;
  root: string;
  scannedFiles: number;
  skippedFiles: number;
  skippedDirectories: number;
  filesWithFindings: number;
  truncated: boolean;
  files: FolderFileResult[];
}

export interface FolderCheckOptions extends CheckOptions {
  extensions?: readonly string[];
  exclude?: readonly string[];
  maxFiles?: number;
}

export function resolveMaxFindings(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_FINDINGS;
  return Math.min(MAX_FINDINGS_LIMIT, Math.max(1, Math.trunc(value)));
}

function resolveMaxFiles(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_FILES;
  return Math.min(MAX_FILES_LIMIT, Math.max(1, Math.trunc(value)));
}

function normalizeExtensions(extensions: readonly string[] | undefined): Set<string> {
  const source = extensions && extensions.length > 0 ? extensions : DEFAULT_EXTENSIONS;
  const result = new Set<string>();
  for (const raw of source) {
    const value = raw.trim().toLowerCase();
    if (!value) continue;
    result.add(value.startsWith(".") ? value : `.${value}`);
  }
  return result.size > 0 ? result : new Set(DEFAULT_EXTENSIONS);
}

const VALID_SCRIPT_NAMES = new Map(SCRIPT_SAMPLES.map((sample) => [sample.name.toLowerCase(), sample.name.toLowerCase()]));
const VALID_SCRIPT_NAME_LIST = SCRIPT_SAMPLES.map((sample) => sample.name).join(", ");

function normalizeIgnoreScripts(ignoreScripts: readonly string[] | undefined): Set<string> {
  const result = new Set<string>();
  if (!ignoreScripts) return result;
  for (const raw of ignoreScripts) {
    const value = String(raw).trim().toLowerCase();
    if (!VALID_SCRIPT_NAMES.has(value)) {
      throw new Error(`Unknown script name in ignore_scripts: "${String(raw)}". Valid names: ${VALID_SCRIPT_NAME_LIST}`);
    }
    result.add(value);
  }
  return result;
}

/**
 * When THAI_CHECK_ALLOWED_ROOTS is set, checkFile, checkFolder, and checkDocument only accept paths
 * inside one of the listed roots (separated by path.delimiter). When it is unset, any readable path is allowed.
 */
export function assertPathAllowed(resolved: string): void {
  const raw = process.env[ALLOWED_ROOTS_ENV];
  if (!raw || !raw.trim()) return;
  const roots = raw
    .split(path.delimiter)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => path.resolve(part));
  if (roots.length === 0) return;
  const allowed = roots.some((rootValue) => {
    // path.relative compares case-insensitively on Windows and case-sensitively elsewhere.
    const relative = path.relative(rootValue, resolved);
    return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  });
  if (!allowed) throw new Error(`Path is outside ${ALLOWED_ROOTS_ENV}: ${resolved}`);
}

function isIndentedCodeLine(text: string): boolean {
  return /^(?: {4}|\t)/.test(text);
}

/**
 * Masks inline code spans delimited by backtick runs of equal length, per CommonMark's rule that an
 * opener run only matches a closer run of the same length. Unmatched runs are left as literal text.
 */
function maskInlineCodeSpans(characters: readonly string[], start: number, end: number, masked: Uint8Array): void {
  let index = start;
  while (index < end) {
    if (characters[index] !== "`") {
      index++;
      continue;
    }
    let openLength = 0;
    while (index + openLength < end && characters[index + openLength] === "`") openLength++;
    let cursor = index + openLength;
    let closeStart = -1;
    while (cursor < end) {
      if (characters[cursor] !== "`") {
        cursor++;
        continue;
      }
      let runLength = 0;
      while (cursor + runLength < end && characters[cursor + runLength] === "`") runLength++;
      if (runLength === openLength) {
        closeStart = cursor;
        break;
      }
      cursor += runLength;
    }
    if (closeStart === -1) {
      index += openLength;
      continue;
    }
    masked.fill(1, index, closeStart + openLength);
    index = closeStart + openLength;
  }
}

/**
 * Returns a mask marking code point indexes that belong to Markdown code: fenced code blocks
 * (backticks or tildes), indented code blocks (four spaces or a tab after a blank line or at the
 * start of the document), and line-scoped inline code spans. This is a close approximation of
 * CommonMark, not a full parser; code blocks inside lists or blockquotes are not special-cased.
 */
function maskMarkdownCode(characters: readonly string[]): Uint8Array {
  const masked = new Uint8Array(characters.length);
  const lines: Array<{ start: number; end: number }> = [];
  let lineStart = 0;
  for (let index = 0; index < characters.length; index++) {
    if (characters[index] === "\n") {
      lines.push({ start: lineStart, end: index });
      lineStart = index + 1;
    }
  }
  lines.push({ start: lineStart, end: characters.length });

  let fence: { char: string; length: number } | undefined;
  let indented = false;
  let previousBlank = true;
  for (const line of lines) {
    const text = characters.slice(line.start, line.end).join("");
    const blank = /^[ \t]*\r?$/.test(text);
    if (fence) {
      masked.fill(1, line.start, line.end);
      const close = /^ {0,3}(`+|~+)[ \t]*\r?$/.exec(text);
      const run = close?.[1];
      if (run && run[0] === fence.char && run.length >= fence.length) {
        fence = undefined;
        previousBlank = true;
      }
      continue;
    }
    if (indented) {
      if (blank) {
        previousBlank = true;
        continue;
      }
      if (isIndentedCodeLine(text)) {
        masked.fill(1, line.start, line.end);
        continue;
      }
      indented = false;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(text);
    const marker = open?.[1];
    if (marker) {
      fence = { char: marker[0] ?? "`", length: marker.length };
      masked.fill(1, line.start, line.end);
      continue;
    }
    if (previousBlank && isIndentedCodeLine(text)) {
      indented = true;
      masked.fill(1, line.start, line.end);
      continue;
    }
    maskInlineCodeSpans(characters, line.start, line.end, masked);
    previousBlank = blank;
  }
  return masked;
}

/** Globs support *, **, and ?. Patterns without a slash match entry names at any depth. Matching is case-insensitive. */
function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern.charAt(index);
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        index++;
        if (pattern[index + 1] === "/") {
          index++;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(char)) {
      source += `\\${char}`;
    } else {
      source += char;
    }
  }
  source += "$";
  return new RegExp(source, "i");
}

interface ExcludeMatcher {
  test(relative: string, name: string): boolean;
}

function compileExcludes(patterns: readonly string[] | undefined): ExcludeMatcher[] {
  const matchers: ExcludeMatcher[] = [];
  for (const raw of patterns ?? []) {
    const normalized = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
    if (!normalized) continue;
    const basenameOnly = !normalized.includes("/");
    const regex = globToRegExp(normalized);
    matchers.push({
      test: (relative, name) => regex.test(basenameOnly ? name : relative),
    });
  }
  return matchers;
}

export function checkText(text: string, options: CheckOptions = {}): CheckResult {
  const maxFindings = resolveMaxFindings(options.maxFindings);
  const ignoredScripts = normalizeIgnoreScripts(options.ignoreScripts);
  const characters = Array.from(text);

  const ignoredLines = new Set<number>();
  const rawLines = text.split("\n");
  for (const [lineIndex, lineText] of rawLines.entries()) {
    if (IGNORE_FILE_PATTERN.test(lineText)) {
      return { ok: true, characterCount: characters.length, findingCount: 0, truncated: false, findings: [] };
    }
    if (IGNORE_NEXT_LINE_PATTERN.test(lineText)) ignoredLines.add(lineIndex + 2);
  }

  const masked = options.skipCode ? maskMarkdownCode(characters) : undefined;
  const findings: Finding[] = [];
  let total = 0;
  let line = 1;
  let column = 1;

  for (let index = 0; index < characters.length; index++) {
    const char = characters[index]!;

    if ((masked === undefined || masked[index] !== 1) && !ignoredLines.has(line)) {
      const codePoint = char.codePointAt(0);
      if (codePoint !== undefined && !isAllowedCodePoint(codePoint)) {
        const script = classifyScript(codePoint);
        if (!ignoredScripts.has(script.toLowerCase())) {
          total++;
          if (findings.length < maxFindings) {
            const before = characters.slice(Math.max(0, index - CONTEXT_RADIUS), index).join("");
            const after = characters.slice(index + 1, index + 1 + CONTEXT_RADIUS).join("");
            findings.push({
              index,
              line,
              column,
              char,
              codePoint: formatCodePoint(codePoint),
              script,
              context: `${before}[${char}]${after}`.replace(/\r?\n/g, " "),
            });
          }
        }
      }
    }

    if (char === "\n") {
      line++;
      column = 1;
    } else {
      column++;
    }
  }

  return {
    ok: total === 0,
    characterCount: characters.length,
    findingCount: total,
    truncated: total > findings.length,
    findings,
  };
}

export async function checkFile(filePath: string, options: CheckOptions = {}): Promise<FileCheckResult> {
  if (!filePath || !filePath.trim()) throw new Error("path must not be empty");
  const resolved = path.resolve(process.cwd(), filePath);
  assertPathAllowed(resolved);
  const info = await stat(resolved).catch(() => undefined);
  if (!info) throw new Error(`File not found: ${resolved}`);
  if (!info.isFile()) throw new Error(`Not a file: ${resolved}`);
  if (info.size > MAX_FILE_BYTES) {
    throw new Error(`File is too large (${info.size} bytes). Limit is ${MAX_FILE_BYTES} bytes.`);
  }
  const text = await readFile(resolved, "utf8");
  return { path: resolved, ...checkText(text, options) };
}

function looksBinary(buffer: Uint8Array): boolean {
  const limit = Math.min(buffer.length, 8000);
  for (let index = 0; index < limit; index++) {
    if (buffer[index] === 0) return true;
  }
  return false;
}

export interface FolderReader {
  readDirectory(directory: string): Promise<Dirent[]>;
  readFile(file: string): Promise<Buffer>;
}

const defaultFolderReader: FolderReader = {
  readDirectory: (directory) => readdir(directory, { withFileTypes: true }),
  readFile: (file) => readFile(file),
};

export async function checkFolder(
  folderPath: string,
  options: FolderCheckOptions = {},
  reader: FolderReader = defaultFolderReader,
): Promise<FolderCheckResult> {
  if (!folderPath || !folderPath.trim()) throw new Error("path must not be empty");
  const root = path.resolve(process.cwd(), folderPath);
  assertPathAllowed(root);
  const info = await stat(root).catch(() => undefined);
  if (!info) throw new Error(`Directory not found: ${root}`);
  if (!info.isDirectory()) throw new Error(`Not a directory: ${root}`);

  const extensions = normalizeExtensions(options.extensions);
  const excludes = compileExcludes(options.exclude);
  const maxFiles = resolveMaxFiles(options.maxFiles);
  const textOptions: CheckOptions = {
    maxFindings: options.maxFindings,
    skipCode: options.skipCode,
    ignoreScripts: options.ignoreScripts,
  };
  const candidates: string[] = [];
  let truncated = false;
  let skippedDirectories = 0;

  const isExcluded = (relative: string, name: string, directory: boolean): boolean =>
    excludes.some(
      (matcher) => matcher.test(relative, name) || (directory && matcher.test(`${relative}/`, name)),
    );

  const walk = async (directory: string, isRoot = false): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await reader.readDirectory(directory);
    } catch (error) {
      if (isRoot) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Cannot read directory: ${directory} (${message})`);
      }
      skippedDirectories++;
      return;
    }
    const ordered = new Map(entries.map((entry) => [entry.name, entry]));
    for (const name of [...ordered.keys()].sort()) {
      if (truncated) return;
      const entry = ordered.get(name)!;
      const full = path.join(directory, name);
      const relative = path.relative(root, full).split(path.sep).join("/");
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        if (isExcluded(relative, entry.name, true)) continue;
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isExcluded(relative, entry.name, false)) continue;
      if (!extensions.has(path.extname(entry.name).toLowerCase())) continue;
      if (candidates.length >= maxFiles) {
        truncated = true;
        return;
      }
      candidates.push(full);
    }
  };
  await walk(root, true);

  let scannedFiles = 0;
  let skippedFiles = 0;
  const files: FolderFileResult[] = [];
  for (const file of candidates) {
    const fileInfo = await stat(file).catch(() => undefined);
    if (!fileInfo || !fileInfo.isFile() || fileInfo.size > MAX_FILE_BYTES) {
      skippedFiles++;
      continue;
    }
    const buffer = await reader.readFile(file).catch(() => undefined);
    if (!buffer || looksBinary(buffer)) {
      skippedFiles++;
      continue;
    }
    scannedFiles++;
    const result = checkText(buffer.toString("utf8"), textOptions);
    if (!result.ok) {
      files.push({
        path: path.relative(root, file).split(path.sep).join("/"),
        findingCount: result.findingCount,
        truncated: result.truncated,
        findings: result.findings,
      });
    }
  }

  return {
    ok: files.length === 0,
    root,
    scannedFiles,
    skippedFiles,
    skippedDirectories,
    filesWithFindings: files.length,
    truncated,
    files,
  };
}
