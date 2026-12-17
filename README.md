# thai-check MCP

[![CI](https://github.com/jaturongsarak-ball/thai-check-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/jaturongsarak-ball/thai-check-mcp/actions/workflows/ci.yml)

Thai version: [README.th.md](README.th.md)

Local MCP server (stdio) that finds characters outside Thai script, ASCII, and common punctuation in text, text files, and documents (DOCX, XLSX, PDF). It reports each finding with line, column, code point, script name, and surrounding context.

## Tools

### `check_text`

Input: `{ text: string, max_findings?: number, skip_code?: boolean, ignore_scripts?: string[] }`

Output is JSON with `ok`, `characterCount`, `findingCount`, `truncated`, and `findings`.

### `check_file`

Input: `{ path: string, max_findings?: number, skip_code?: boolean, ignore_scripts?: string[] }`

Reads a UTF-8 text file up to 1 MiB. Relative paths resolve from the server working directory. Output is the same JSON plus `path`.

### `check_folder`

Input: `{ path?: string, extensions?: string[], exclude?: string[], max_findings?: number, max_files?: number, skip_code?: boolean, ignore_scripts?: string[] }`

Recursively scans a directory (default `.`) for files whose extension is in `extensions` (default: common text and code extensions such as `.md`, `.txt`, `.json`, `.ts`, `.tsx`, `.js`, `.py`, `.yml`, `.html`, `.css`).

- Skips directories: `.git`, `node_modules`, `dist`, `build`, `coverage`, `vendor`, `.next`, `.nuxt`, `.turbo`, `.cache`, `.venv`, `venv`, `__pycache__`.
- Skips paths matching `exclude` globs. `*` and `?` match within one path segment, `**` matches across segments. Patterns without `/` match file or directory names at any depth; patterns with `/` match the path relative to the scanned root. A trailing `/` or `/**` can target a directory (for example `generated/`, `docs/nested/**`). Matching is case-insensitive.
- Skips files larger than 1 MiB and binary files (files containing a NUL byte in the first 8000 bytes).
- Stops after `max_files` candidate files (1-5000, default 1000) and sets `truncated` when the limit is hit.
- Errors when the target directory cannot be read. Directories nested inside it that cannot be read are counted in `skippedDirectories` and skipped.

Output is JSON with `ok`, `root`, `scannedFiles`, `skippedFiles`, `skippedDirectories`, `filesWithFindings`, `truncated`, and `files`. Each entry in `files` is a file with findings: `{ path (relative to root, forward slashes), findingCount, truncated, findings }`.

### `check_document`

Input: `{ path: string, max_findings?: number, ignore_scripts?: string[] }`

Extracts text from a `.docx`, `.xlsx`, or `.pdf` file up to 20 MiB and reports characters outside Thai script, ASCII, and common punctuation. Relative paths resolve from the server working directory.

- DOCX: reads the main document body with `mammoth`. Every finding has `location` set to `"body"`, and `line` and `column` refer to the extracted text.
- XLSX: reads every worksheet with `read-excel-file`. Each cell value is converted to text and cells in a row are joined with tabs. `location` is the worksheet name and `line` is the row of the extracted sheet text (normally matching the worksheet row number when data starts at row 1).
- PDF: extracts the text layer of every page with `unpdf` (PDF.js). `location` is `page N`, and `line` and `column` are relative to that page. Scanned image-only pages have no text layer, so OCR is not performed.

Output is JSON with `ok`, `path`, `format` (`"docx"`, `"xlsx"`, or `"pdf"`), `characterCount`, `findingCount`, `truncated`, `findings`, and `warnings`. Entries in `findings` have the same fields as other tools plus `location`; findings from all parts are combined in document order and capped at `max_findings`. Headers, footers, comments, and text inside images are not checked. Malformed, encrypted, or password-protected files return an error. Supports `ignore_scripts`; ignore markers work when the extracted text contains them.

`warnings` is an empty array unless text is missing. For PDFs, every page with no text layer produces a warning; for DOCX and XLSX, a document with no extracted text produces one warning. Warnings do not change `ok`, so callers should check `warnings` and `characterCount` before treating a clean result as complete.

### `list_scripts`

No input. Returns `{ scripts: [{ name, exampleChar, codePoint }] }` listing every script name that findings can report, including `Other`, with one example character for each. Use these exact names in `ignore_scripts`.

## Outputs

Every tool declares an `outputSchema` describing its result. Successful calls return the result twice: as pretty-printed JSON in `content` (text) and as a structured object in `structuredContent` that matches the schema. Failed calls set `isError: true` and return `{ ok: false, error: "..." }` as text without `structuredContent`.

## Finding fields

Each entry in `findings` has `index` (0-based code point offset in the text), `line` and `column` (1-based, counted in Unicode code points), `char`, `codePoint`, `script`, and `context`. Because columns count code points, Thai vowels and tone marks count as separate code points, so editor column numbers may differ slightly. Findings are counted per character: a 6-character foreign word produces 6 findings.

## Options

- `max_findings`: 1-500, default 50. Per text, per file, or per document. When more findings exist the list is capped and `truncated` is true. For long documents with many findings, raise it toward 500 so the cap is not hit.
- `skip_code`: when true, ignores Markdown code: fenced code blocks (three or more backticks or tildes), indented code blocks (four spaces or a tab at the start of the document or after a blank line), and inline code spans (line-scoped, matched by backtick runs of equal length; unmatched runs stay literal). This approximates CommonMark; code blocks nested in lists or blockquotes are not special-cased.
- `ignore_scripts`: array of script names to ignore, taken from `list_scripts` (for example `["Cyrillic", "Han (CJK)"]`). Matching is case-insensitive. Unknown names are rejected with an error that lists the valid names, so typos cannot silently disable the check.
- `exclude` (`check_folder` only): glob patterns for paths to skip, as described above.

## Ignore markers

Text, files, and extracted document text can opt out of findings with HTML-comment markers:

- `<!-- thai-check-ignore-next-line -->` on a line ignores findings on the following line.
- `<!-- thai-check-ignore-file -->` anywhere in the text ignores the whole text or file.

Markers allow spaces inside the comment delimiters. They are plain text directives, not rendered output; use them only for intentional quotations or references to other scripts.

## Security and allowed roots

By default, `check_file`, `check_folder`, and `check_document` can read any file the current OS user can read, including absolute paths outside the working directory. Findings include a short `context` excerpt around each flagged character.

To restrict which paths the server accepts, set the environment variable `THAI_CHECK_ALLOWED_ROOTS` to one or more roots separated by the platform path delimiter (`;` on Windows, `:` on POSIX). When set, any path outside those roots is rejected with an error before the filesystem is touched. Relative paths still resolve from the server working directory. Example OpenCode config:

```jsonc
"environment": {
  "THAI_CHECK_ALLOWED_ROOTS": "C:\\path\\to\\allowed-root"
}
```

## Allowed characters

- Thai script (U+0E00-U+0E7F)
- ASCII (U+0000-U+007F)
- Common punctuation listed in `ALLOWED_PUNCTUATION` (dashes, curly quotes, bullet, ellipsis, arrows, no-break space)

Everything else is reported as a finding, labeled with its script (for example Cyrillic, Han (CJK), Hangul, Arabic, Greek, Hiragana, Katakana) or `Other` when unknown. This includes emoji, symbols, and invisible format characters such as zero-width spaces; when they are intentional, use ignore markers or `ignore_scripts` (for example `["Symbol", "Punctuation/Format"]`).

## Development

Requires Node.js 22 or newer.

```sh
npm install
npm run build
npm run typecheck
npm test
npm run test:coverage
```

CI runs typecheck, tests, and coverage on Ubuntu and Windows with Node.js 22 and 24.

The test suite covers 100% of lines, branches, and functions. Keep it there when changing code; use the injectable `FolderReader` parameter of `checkFolder` or the exported helpers in `checker.ts`, `documents.ts`, `server.ts`, and `entry.ts` instead of suppressing coverage.

## Use with OpenCode

Clone the repository, run `npm ci` and `npm run build`, then add the server to your global `opencode.jsonc` (or via `opencode mcp add`):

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

On macOS or Linux, use POSIX paths instead, for example `"command": ["node", "/path/to/thai-check-mcp/dist/index.js"]` and `"cwd": "/path/to/thai-check-mcp"`.

After connecting, OpenCode exposes the tools as `thai_check_check_text`, `thai_check_check_file`, `thai_check_check_folder`, `thai_check_check_document`, and `thai_check_list_scripts`.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, project layout, and guidelines. Use the issue templates to report a bug or request a feature.

## License

MIT
