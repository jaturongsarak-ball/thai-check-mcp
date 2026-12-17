import { test } from "node:test";
import assert from "node:assert/strict";
import type { Dirent } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ALLOWED_PUNCTUATION,
  ALLOWED_ROOTS_ENV,
  checkFile,
  checkFolder,
  checkText,
  classifyScript,
  DEFAULT_MAX_FINDINGS,
  formatCodePoint,
  isAllowedCodePoint,
  listScripts,
  MAX_FILE_BYTES,
  MAX_FINDINGS_LIMIT,
  type FolderReader,
} from "./checker.js";

// "สวัสดี" (hello) written with escapes so this source file stays ASCII-only.
const THAI_GREETING = "\u0E2A\u0E27\u0E31\u0E2A\u0E14\u0E35";
const CYRILLIC = String.fromCodePoint(0x0432);
const HAN = String.fromCodePoint(0x65e5);
const HANGUL = String.fromCodePoint(0xac00);
const ARABIC = String.fromCodePoint(0x0642);
const BACKTICK = "`";

test("clean Thai, English, and allowed punctuation produces no findings", () => {
  const punctuation = Array.from(ALLOWED_PUNCTUATION)
    .map((codePoint) => String.fromCodePoint(codePoint))
    .join("");
  const text = `${THAI_GREETING} hello world 123\n${punctuation} ok\t!`;
  const result = checkText(text);
  assert.equal(result.ok, true);
  assert.equal(result.findingCount, 0);
  assert.equal(result.findings.length, 0);
  assert.equal(result.truncated, false);
  assert.equal(result.characterCount, Array.from(text).length);
});

test("reports a Cyrillic character with line, column, code point, script, and context", () => {
  const text = `${THAI_GREETING} ${CYRILLIC} ok`;
  const result = checkText(text);
  assert.equal(result.ok, false);
  assert.equal(result.findingCount, 1);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.findings, [
    {
      index: 7,
      line: 1,
      column: 8,
      char: CYRILLIC,
      codePoint: "U+0432",
      script: "Cyrillic",
      context: `${THAI_GREETING} [${CYRILLIC}] ok`,
    },
  ]);
});

test("reports line and column for characters on later lines", () => {
  const text = `a${HAN}\n${HANGUL} ${ARABIC}`;
  const result = checkText(text);
  assert.equal(result.findingCount, 3);
  assert.deepEqual(
    result.findings.map((finding) => ({
      line: finding.line,
      column: finding.column,
      script: finding.script,
      codePoint: finding.codePoint,
    })),
    [
      { line: 1, column: 2, script: "Han (CJK)", codePoint: "U+65E5" },
      { line: 2, column: 1, script: "Hangul", codePoint: "U+AC00" },
      { line: 2, column: 3, script: "Arabic", codePoint: "U+0642" },
    ],
  );
});

test("counts lines and columns for CRLF and surrogate pairs by code point", () => {
  const emoji = String.fromCodePoint(0x1f600);
  const text = `${emoji}${CYRILLIC}\r\n${HAN}`;
  const result = checkText(text);
  assert.equal(result.findingCount, 3);
  assert.equal(result.characterCount, 5);
  assert.deepEqual(
    result.findings.map((finding) => ({
      index: finding.index,
      line: finding.line,
      column: finding.column,
      script: finding.script,
      codePoint: finding.codePoint,
    })),
    [
      { index: 0, line: 1, column: 1, script: "Emoji/Symbol", codePoint: "U+1F600" },
      { index: 1, line: 1, column: 2, script: "Cyrillic", codePoint: "U+0432" },
      { index: 4, line: 2, column: 1, script: "Han (CJK)", codePoint: "U+65E5" },
    ],
  );
});

test("caps findings at maxFindings and marks truncated", () => {
  const text = CYRILLIC.repeat(60);
  const defaultResult = checkText(text);
  assert.equal(defaultResult.findingCount, 60);
  assert.equal(defaultResult.findings.length, DEFAULT_MAX_FINDINGS);
  assert.equal(defaultResult.truncated, true);

  const limited = checkText(text, { maxFindings: 5 });
  assert.equal(limited.findingCount, 60);
  assert.equal(limited.findings.length, 5);
  assert.equal(limited.truncated, true);

  const clampedLow = checkText(text, { maxFindings: 0 });
  assert.equal(clampedLow.findings.length, 1);

  const longText = CYRILLIC.repeat(600);
  const clampedHigh = checkText(longText, { maxFindings: 100000 });
  assert.equal(clampedHigh.findingCount, 600);
  assert.equal(clampedHigh.findings.length, MAX_FINDINGS_LIMIT);
  assert.equal(clampedHigh.truncated, true);
});

test("skipCode ignores Markdown fenced code blocks and inline code spans", () => {
  const text = [
    `Intro ${CYRILLIC} outside`,
    "```js",
    `const x = "${CYRILLIC}";`,
    "```",
    `Inline \`code ${CYRILLIC}\` then ${CYRILLIC} here`,
  ].join("\n");

  const strict = checkText(text);
  assert.equal(strict.findingCount, 4);

  const masked = checkText(text, { skipCode: true });
  assert.equal(masked.findingCount, 2);
  assert.deepEqual(
    masked.findings.map((finding) => ({ line: finding.line, column: finding.column, char: finding.char })),
    [
      { line: 1, column: 7, char: CYRILLIC },
      { line: 5, column: 22, char: CYRILLIC },
    ],
  );
});

test("skipCode keeps tilde fences ignored and still reports text after them", () => {
  const text = ["~~~", `inside ${CYRILLIC}`, "~~~", `after ${HAN}`].join("\n");
  const result = checkText(text, { skipCode: true });
  assert.equal(result.findingCount, 1);
  assert.equal(result.findings[0]?.script, "Han (CJK)");
  assert.equal(result.findings[0]?.line, 4);
  assert.equal(result.findings[0]?.column, 7);
});

test("skipCode masks indented code blocks but not indented paragraph continuation lines", () => {
  const code = [`    ${CYRILLIC} indented`, `\t${HAN} tabbed`, "plain", "```", `inside ${ARABIC}`, "```"].join("\n");
  assert.equal(checkText(code, { skipCode: true }).findingCount, 0);

  // A four-space indented line right after a paragraph line is paragraph continuation, not a code block.
  const continuation = `paragraph\n    ${CYRILLIC}`;
  const result = checkText(continuation, { skipCode: true });
  assert.equal(result.findingCount, 1);
  assert.equal(result.findings[0]?.line, 2);
  assert.equal(result.findings[0]?.column, 5);
});

test("skipCode matches inline code spans by equal-length backtick runs and leaves unmatched runs literal", () => {
  const oddRuns = `${BACKTICK}a${BACKTICK}${BACKTICK}${CYRILLIC}${BACKTICK}b${BACKTICK}`;
  assert.equal(checkText(oddRuns, { skipCode: true }).findingCount, 0);

  const doubleSpan = `${BACKTICK}${BACKTICK}code ${BACKTICK} inner ${CYRILLIC}${BACKTICK}${BACKTICK}`;
  assert.equal(checkText(doubleSpan, { skipCode: true }).findingCount, 0);

  const unmatched = `${BACKTICK}${BACKTICK}${CYRILLIC}${BACKTICK}`;
  assert.equal(checkText(unmatched, { skipCode: true }).findingCount, 1);
});

test("skipCode treats an unclosed fence as running to the end of the text", () => {
  const text = ["```", `still code ${CYRILLIC}`, `more ${HAN}`].join("\n");
  assert.equal(checkText(text, { skipCode: true }).findingCount, 0);
});

test("ignoreScripts skips listed scripts case-insensitively", () => {
  const text = `${CYRILLIC} ${HAN} ${HANGUL}`;
  const result = checkText(text, { ignoreScripts: ["cyrillic", "HANGUL"] });
  assert.equal(result.findingCount, 1);
  assert.equal(result.findings[0]?.script, "Han (CJK)");
  assert.equal(result.findings[0]?.line, 1);
  assert.equal(result.findings[0]?.column, 3);
});

test("classifies common scripts and allows the expected code points", () => {
  assert.equal(classifyScript(0x0432), "Cyrillic");
  assert.equal(classifyScript(0x65e5), "Han (CJK)");
  assert.equal(classifyScript(0xac00), "Hangul");
  assert.equal(classifyScript(0x0642), "Arabic");
  assert.equal(classifyScript(0x3042), "Hiragana");
  assert.equal(classifyScript(0x30a2), "Katakana");
  assert.equal(classifyScript(0x03b1), "Greek");
  assert.equal(classifyScript(0x0041), "Other");
  assert.equal(formatCodePoint(0x0432), "U+0432");
  assert.equal(formatCodePoint(0x1f600), "U+1F600");

  assert.equal(isAllowedCodePoint(0x0e2a), true);
  assert.equal(isAllowedCodePoint(0x0041), true);
  assert.equal(isAllowedCodePoint(0x2014), true);
  assert.equal(isAllowedCodePoint(0x0432), false);
});

test("checkFile scans a file, forwards options, and rejects missing or non-file paths", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const goodFile = path.join(dir, "good.txt");
  const badFile = path.join(dir, "bad.txt");
  const markdownFile = path.join(dir, "doc.md");
  await writeFile(goodFile, `${THAI_GREETING} ok`, "utf8");
  await writeFile(badFile, `${THAI_GREETING} ${CYRILLIC}`, "utf8");
  await writeFile(markdownFile, `\`${CYRILLIC}\``, "utf8");

  const clean = await checkFile(goodFile);
  assert.equal(clean.ok, true);
  assert.equal(clean.path, path.resolve(goodFile));
  assert.equal(clean.findingCount, 0);

  const flagged = await checkFile(badFile, { maxFindings: 3 });
  assert.equal(flagged.ok, false);
  assert.equal(flagged.findingCount, 1);
  assert.equal(flagged.findings[0]?.script, "Cyrillic");
  assert.equal(flagged.path, path.resolve(badFile));

  const skipped = await checkFile(markdownFile, { skipCode: true });
  assert.equal(skipped.ok, true);
  const ignored = await checkFile(badFile, { ignoreScripts: ["Cyrillic"] });
  assert.equal(ignored.ok, true);

  await assert.rejects(() => checkFile(path.join(dir, "missing.txt")), /File not found/);
  await assert.rejects(() => checkFile(dir), /Not a file/);
  await assert.rejects(() => checkFile("   "), /path must not be empty/);
});

test("checkFile rejects files over MAX_FILE_BYTES", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-big-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const big = path.join(dir, "big.txt");
  await writeFile(big, Buffer.alloc(MAX_FILE_BYTES + 1, 0x61));
  await assert.rejects(() => checkFile(big), /too large/);
});

test("ALLOWED_ROOTS_ENV restricts checkFile and checkFolder to the listed roots", async (t) => {
  const outer = await mkdtemp(path.join(os.tmpdir(), "thai-check-roots-"));
  t.after(async () => {
    await rm(outer, { recursive: true, force: true });
  });
  const inside = path.join(outer, "inside");
  const outside = path.join(outer, "outside");
  await mkdir(inside, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(inside, "ok.txt"), "ok", "utf8");
  await writeFile(path.join(outside, "bad.txt"), CYRILLIC, "utf8");
  const previous = process.env[ALLOWED_ROOTS_ENV];
  process.env[ALLOWED_ROOTS_ENV] = inside;
  try {
    const insideFile = await checkFile(path.join(inside, "ok.txt"));
    assert.equal(insideFile.ok, true);
    const insideFolder = await checkFolder(inside);
    assert.equal(insideFolder.scannedFiles, 1);
    await assert.rejects(() => checkFile(path.join(outside, "bad.txt")), /outside THAI_CHECK_ALLOWED_ROOTS/);
    await assert.rejects(() => checkFolder(outside), /outside THAI_CHECK_ALLOWED_ROOTS/);

    if (process.platform === "win32") {
      process.env[ALLOWED_ROOTS_ENV] = inside.toUpperCase();
      const upperRoot = await checkFile(path.join(inside, "ok.txt"));
      assert.equal(upperRoot.ok, true);
    }

    process.env[ALLOWED_ROOTS_ENV] = path.delimiter;
    const delimiterOnly = await checkFile(path.join(outside, "bad.txt"));
    assert.equal(delimiterOnly.ok, false);
    assert.equal(delimiterOnly.findingCount, 1);
  } finally {
    if (previous === undefined) delete process.env[ALLOWED_ROOTS_ENV];
    else process.env[ALLOWED_ROOTS_ENV] = previous;
  }
});

test("checkFolder scans matching text files recursively and skips ignored directories and binary files", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-folder-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(path.join(dir, "docs", "nested"), { recursive: true });
  await mkdir(path.join(dir, "node_modules", "pkg"), { recursive: true });
  await writeFile(path.join(dir, "docs", "good.md"), `${THAI_GREETING} ok`, "utf8");
  await writeFile(path.join(dir, "docs", "nested", "bad.md"), `x ${CYRILLIC} y`, "utf8");
  await writeFile(path.join(dir, "notes.txt"), `${THAI_GREETING}\n${ARABIC}`, "utf8");
  await writeFile(path.join(dir, "ignore.log"), CYRILLIC, "utf8");
  await writeFile(path.join(dir, "node_modules", "pkg", "bad.md"), CYRILLIC, "utf8");
  await writeFile(path.join(dir, "image.md"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  await writeFile(path.join(dir, "docs", "nested", "big.md"), Buffer.alloc(MAX_FILE_BYTES + 1, 0x61));

  const result = await checkFolder(dir);
  assert.equal(result.ok, false);
  assert.equal(result.root, path.resolve(dir));
  assert.equal(result.scannedFiles, 3);
  assert.equal(result.skippedFiles, 2);
  assert.equal(result.skippedDirectories, 0);
  assert.equal(result.filesWithFindings, 2);
  assert.equal(result.truncated, false);
  assert.deepEqual(
    result.files.map((file) => file.path).sort(),
    ["docs/nested/bad.md", "notes.txt"],
  );
  const notes = result.files.find((file) => file.path === "notes.txt");
  assert.equal(notes?.findingCount, 1);
  assert.equal(notes?.findings[0]?.line, 2);
  assert.equal(notes?.findings[0]?.column, 1);

  const custom = await checkFolder(dir, { extensions: [".log"] });
  assert.equal(custom.scannedFiles, 1);
  assert.equal(custom.filesWithFindings, 1);
  assert.equal(custom.files[0]?.path, "ignore.log");

  const ignored = await checkFolder(dir, { ignoreScripts: ["Cyrillic", "Arabic"] });
  assert.equal(ignored.scannedFiles, 3);
  assert.equal(ignored.filesWithFindings, 0);
  assert.equal(ignored.ok, true);

  const limited = await checkFolder(dir, { maxFiles: 1 });
  assert.equal(limited.scannedFiles, 1);
  assert.equal(limited.truncated, true);

  await assert.rejects(() => checkFolder("   "), /path must not be empty/);
  await assert.rejects(() => checkFolder(path.join(dir, "missing")), /Directory not found/);
  await assert.rejects(() => checkFolder(path.join(dir, "notes.txt")), /Not a directory/);
});

test("listScripts returns samples that classify to their own script and are not allowed characters", () => {
  const result = listScripts();
  const names = result.scripts.map((script) => script.name);
  for (const expected of ["Cyrillic", "Han (CJK)", "Hangul", "Arabic", "Emoji/Symbol", "Other"]) {
    assert.ok(names.includes(expected), `expected script ${expected}`);
  }
  for (const script of result.scripts) {
    const codePoint = script.exampleChar.codePointAt(0);
    assert.ok(codePoint !== undefined);
    assert.equal(formatCodePoint(codePoint), script.codePoint);
    assert.equal(classifyScript(codePoint), script.name);
    assert.equal(isAllowedCodePoint(codePoint), false);
  }
});

test("ignoreScripts rejects unknown names with the valid list", () => {
  assert.throws(
    () => checkText("ok", { ignoreScripts: ["Cyrilic"] }),
    /Unknown script name in ignore_scripts: "Cyrilic".*Cyrillic/,
  );
  assert.throws(() => checkText("ok", { ignoreScripts: [""] }), /Unknown script name in ignore_scripts/);
  assert.equal(checkText(CYRILLIC, { ignoreScripts: ["other"] }).findingCount, 1);
  const otherChar = String.fromCodePoint(0x00aa);
  assert.equal(checkText(otherChar, { ignoreScripts: ["other"] }).findingCount, 0);
});

test("ignore markers skip the next line and whole file", () => {
  const text = ["ok", "<!-- thai-check-ignore-next-line -->", `intentional ${CYRILLIC}`, `not ignored ${HAN}`].join(
    "\n",
  );
  const result = checkText(text);
  assert.equal(result.findingCount, 1);
  assert.equal(result.findings[0]?.script, "Han (CJK)");
  assert.equal(result.findings[0]?.line, 4);

  const fileText = `intro\n<!-- thai-check-ignore-file -->\n${CYRILLIC}\n${HAN}`;
  const ignoredFile = checkText(fileText);
  assert.equal(ignoredFile.ok, true);
  assert.equal(ignoredFile.findingCount, 0);
  assert.equal(ignoredFile.characterCount, Array.from(fileText).length);
});

test("checkFolder honours exclude glob patterns for directories and files", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-exclude-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(path.join(dir, "generated"), { recursive: true });
  await mkdir(path.join(dir, "docs", "nested"), { recursive: true });
  await writeFile(path.join(dir, "generated", "bad.md"), CYRILLIC, "utf8");
  await writeFile(path.join(dir, "docs", "gen.min.md"), CYRILLIC, "utf8");
  await writeFile(path.join(dir, "docs", "keep.md"), `${THAI_GREETING} ok`, "utf8");
  await writeFile(path.join(dir, "docs", "nested", "app.min.md"), CYRILLIC, "utf8");

  const all = await checkFolder(dir);
  assert.equal(all.scannedFiles, 4);
  assert.equal(all.filesWithFindings, 3);

  const excluded = await checkFolder(dir, { exclude: ["generated", "**/*.min.md"] });
  assert.equal(excluded.scannedFiles, 1);
  assert.equal(excluded.ok, true);
  assert.equal(excluded.filesWithFindings, 0);

  const byPath = await checkFolder(dir, { exclude: ["docs/keep.md"] });
  assert.equal(byPath.scannedFiles, 3);
  assert.equal(byPath.filesWithFindings, 3);

  const byDirSlash = await checkFolder(dir, { exclude: ["./generated/"] });
  assert.equal(byDirSlash.scannedFiles, 3);
  assert.equal(byDirSlash.filesWithFindings, 2);

  const byGlobDir = await checkFolder(dir, { exclude: ["docs/nested/**"] });
  assert.equal(byGlobDir.scannedFiles, 3);
  assert.equal(byGlobDir.filesWithFindings, 2);

  const byQuestion = await checkFolder(dir, { exclude: ["docs/gen.mi?.md"] });
  assert.equal(byQuestion.scannedFiles, 3);
  assert.equal(byQuestion.filesWithFindings, 2);

  const blankPatterns = await checkFolder(dir, { exclude: ["", "  ", "./"] });
  assert.equal(blankPatterns.scannedFiles, 4);
  assert.equal(blankPatterns.filesWithFindings, 3);
});

test("skipCode handles nested fence markers, indented block boundaries, and blank lines", () => {
  const nestedFence = ["````md", "```", `inside ${CYRILLIC}`, "````", `after ${HAN}`].join("\n");
  const nested = checkText(nestedFence, { skipCode: true });
  assert.equal(nested.findingCount, 1);
  assert.equal(nested.findings[0]?.script, "Han (CJK)");
  assert.equal(nested.findings[0]?.line, 5);

  const tildeInsideBackticks = ["```", "~~~", `inside ${CYRILLIC}`, "```", `after ${HAN}`].join("\n");
  const tilde = checkText(tildeInsideBackticks, { skipCode: true });
  assert.equal(tilde.findingCount, 1);
  assert.equal(tilde.findings[0]?.line, 5);

  const indentedEnd = [`    ${CYRILLIC}`, `plain ${HAN}`].join("\n");
  const boundary = checkText(indentedEnd, { skipCode: true });
  assert.equal(boundary.findingCount, 1);
  assert.equal(boundary.findings[0]?.line, 2);
  assert.equal(boundary.findings[0]?.column, 7);

  const withBlank = [`    ${CYRILLIC}`, "", `    ${HAN}`, "", `plain ${HANGUL}`].join("\n");
  const blank = checkText(withBlank, { skipCode: true });
  assert.equal(blank.findingCount, 1);
  assert.equal(blank.findings[0]?.script, "Hangul");
  assert.equal(blank.findings[0]?.line, 5);
});

test("ignore markers tolerate extra spaces in the comment", () => {
  const nextLine = `<!--   thai-check-ignore-next-line   -->\r\n${CYRILLIC}\r\n${HAN}`;
  const result = checkText(nextLine);
  assert.equal(result.findingCount, 1);
  assert.equal(result.findings[0]?.script, "Han (CJK)");
  assert.equal(result.findings[0]?.line, 3);
  assert.equal(checkText(`<!--  thai-check-ignore-file  -->\n${CYRILLIC}`).findingCount, 0);
});

test("extensions normalize dots, skip blank entries, and fall back to defaults when all are blank", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-ext-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(path.join(dir, "a.LOG"), CYRILLIC, "utf8");
  await writeFile(path.join(dir, "b.md"), CYRILLIC, "utf8");

  const noDot = await checkFolder(dir, { extensions: ["", "  ", "LOG"] });
  assert.equal(noDot.scannedFiles, 1);
  assert.equal(noDot.files[0]?.path, "a.LOG");

  const blanks = await checkFolder(dir, { extensions: ["", "   "] });
  assert.equal(blanks.scannedFiles, 1);
  assert.equal(blanks.files[0]?.path, "b.md");
});

test("checkFolder handles unreadable directories and files and non-file entries through an injected reader", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-reader-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const locked = path.join(dir, "locked");
  const unreadable = path.join(dir, "unreadable.md");
  await mkdir(locked, { recursive: true });
  await writeFile(path.join(dir, "ok.md"), `${THAI_GREETING} ok`, "utf8");
  await writeFile(unreadable, `${THAI_GREETING} unreadable`, "utf8");
  await writeFile(path.join(locked, "secret.md"), CYRILLIC, "utf8");

  const readDirectory: FolderReader["readDirectory"] = (directory) => readdir(directory, { withFileTypes: true });
  const readFileText: FolderReader["readFile"] = (file) => readFile(file);
  const reader: FolderReader = {
    readDirectory: async (directory) => {
      if (path.resolve(directory) === path.resolve(locked)) throw new Error("EACCES: permission denied");
      if (path.resolve(directory) === path.resolve(dir)) {
        const real = await readDirectory(directory);
        const ghost = { name: "ghost.md", isDirectory: () => false, isFile: () => true } as unknown as Dirent;
        const pipe = { name: "pipe", isDirectory: () => false, isFile: () => false } as unknown as Dirent;
        return [...real, ghost, pipe];
      }
      return readDirectory(directory);
    },
    readFile: async (file) => {
      if (path.resolve(file) === path.resolve(unreadable)) throw new Error("EIO: cannot read file");
      return readFileText(file);
    },
  };

  const result = await checkFolder(dir, {}, reader);
  assert.equal(result.scannedFiles, 1);
  assert.equal(result.skippedFiles, 2);
  assert.equal(result.skippedDirectories, 1);
  assert.equal(result.filesWithFindings, 0);
  assert.equal(result.ok, true);

  const failingRoot: FolderReader = {
    readDirectory: () => Promise.reject(new Error("EACCES: locked root")),
    readFile: readFileText,
  };
  await assert.rejects(() => checkFolder(dir, {}, failingRoot), /Cannot read directory: .*EACCES: locked root/);
  const stringFailure: FolderReader = {
    readDirectory: () => Promise.reject("plain failure"),
    readFile: readFileText,
  };
  await assert.rejects(() => checkFolder(dir, {}, stringFailure), /\(plain failure\)/);
});
