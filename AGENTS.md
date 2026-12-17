# Project instructions

## Commands

- Install: `npm install`
- Build: `npm run build`
- Typecheck: `npm run typecheck`
- Test: `npm test` (builds first, then runs Node's built-in test runner on the compiled test files `dist/checker.test.js`, `dist/documents.test.js`, and `dist/server.test.js`)
- Test with coverage: `npm run test:coverage` (same run with Node's built-in coverage report)
- Run the server over stdio: `npm start` (built output) or `npm run dev` (tsx, for development)

## Architecture

- `src/index.ts`: executable entry point. It carries the shebang used by `bin` and only calls `run(main)` from `entry.ts`; keep it this thin.
- `src/entry.ts`: `main()` connects the MCP server to stdio, `handleFatal()` logs to stderr and exits with code 1, and `run(start)` wires `start().catch(...)` to `handleFatal`. Keeping this out of `index.ts` lets tests import it without starting stdio.
- `src/server.ts`: registers the MCP tools (`check_text`, `check_file`, `check_folder`, `check_document`, `list_scripts`) with Zod input schemas where applicable and output schemas for every tool, reads the package version from `package.json` (`readPackageVersion`), exposes `toolError` for tests, and holds the compile-time assertions that tie the Zod output schemas to the TypeScript result types.
- `src/checker.ts`: pure detection logic, allowed punctuation set, script ranges and samples (`listScripts`), Markdown code masking (fenced, indented, inline), ignore markers, allowed-roots check, exclude globs, folder walking, and file reading. `checkFolder` accepts an optional `FolderReader` parameter (defaults to `fs.readdir` and `fs.readFile`) so tests can simulate unreadable directories, unreadable files, and non-file entries deterministically. `resolveMaxFindings` and `assertPathAllowed` are exported for `documents.ts`. No MCP or document-parser imports here.
- `src/documents.ts`: `checkDocument` reads `.docx` (via `mammoth`), `.xlsx` (via `read-excel-file`), and `.pdf` (via `unpdf`, which wraps PDF.js) files up to 20 MiB. Parsers are loaded with dynamic `import()` inside the extractors so server startup stays light. Text is split into segments (DOCX body, each XLSX sheet, each PDF page), each segment is checked with `checkText`, and findings are aggregated with a `location` (`"body"`, sheet name, or `page N`). `warnings` lists PDF pages with no text layer and reports empty DOCX/XLSX documents without changing `ok`. Parser errors are wrapped as `Failed to read <FORMAT> document: ...` using the exported `documentErrorMessage` helper. PDF.js is opened with `verbosity: 0` and its loading task is destroyed in `finally`. Requires Node.js 22 or newer because of `unpdf`.
- `src/*.test.ts`: node:test tests. `checker.test.ts` covers unit behavior; `documents.test.ts` generates minimal DOCX/XLSX fixtures with JSZip and handcrafted PDFs to cover document parsing; `server.test.ts` spawns `dist/index.js` and talks to it over stdio with the MCP client, and also unit-tests `entry.ts` and the exported helpers.

## Conventions

- ESM with `"type": "module"`; relative imports use `.js` extensions (NodeNext resolution).
- Strict TypeScript with `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, and `noFallthroughCasesInSwitch`. Keep `checker.ts` free of MCP or transport dependencies.
- With stdio transport, stdout is reserved for JSON-RPC. Log only to stderr (`console.error`).
- Allowed characters are Thai script (U+0E00-U+0E7F), ASCII, and the punctuation listed in `ALLOWED_PUNCTUATION`. Every other character is reported as a finding unless its script is listed in `ignoreScripts` or it sits inside Markdown code when `skipCode` is true.
- `ignoreScripts` names are validated against `SCRIPT_SAMPLES`; unknown names throw an error listing the valid names. Keep `SCRIPT_SAMPLES` complete for every name used in `SCRIPT_RANGES` plus `Other`, and keep `listScripts` examples classifying to their own name.
- `skipCode` masks fenced code blocks (backticks or tildes), indented code blocks (four spaces or a tab after a blank line or at the start), and line-scoped inline code spans matched by equal-length backtick runs. This approximates CommonMark and is documented as such in the README.
- Ignore markers `<!-- thai-check-ignore-next-line -->` and `<!-- thai-check-ignore-file -->` are handled in `checkText` before any findings are collected.
- `checkFile`, `checkFolder`, and `checkDocument` reject blank paths. When `THAI_CHECK_ALLOWED_ROOTS` is set, all three reject resolved paths outside the listed roots before touching the filesystem.
- `checkFolder` skips directories in `SKIP_DIRECTORIES`, files matched by `exclude` globs (`*`, `**`, `?`; matching is case-insensitive; patterns without `/` match names at any depth; patterns with `/` match paths relative to root), files over 1 MiB, and binary files. It returns only files with findings, counts nested unreadable directories in `skippedDirectories`, and throws if the root directory cannot be read. Entry names are sorted by code unit for determinism.
- `checkDocument` accepts only `.docx`, `.xlsx`, and `.pdf` (case-insensitive extension), rejects missing/non-file/oversized (>20 MiB) paths, and converts XLSX cell values to text joined by tabs within a row. Findings across segments are capped at `max_findings`; `line`, `column`, and `index` are relative to the segment named by `location`. Scanned image-only PDFs have no text layer and are not OCR'd; each text-less PDF page adds a warning to `warnings`, and an empty DOCX/XLSX adds a single warning. Warnings never affect `ok` or finding counts.
- Every tool declares an `outputSchema` and returns both pretty-printed JSON text in `content` and the same object in `structuredContent`. Error results set `isError: true` and skip `structuredContent`. The `Assert*OutputMatches` types in `server.ts` must keep compiling whenever result types change.
- Keep tests deterministic and offline; do not require network access.

## Do not touch

- Do not edit `node_modules/` or `dist/` by hand; regenerate `dist/` with `npm run build`. Both directories are gitignored.
- Secrets or `.env` files (none should be added to this repository).

## Verification

- After changing code, run `npm run typecheck` and `npm test`.
- Keep line, branch, and function coverage at 100% (`npm run test:coverage`). Use the injectable `FolderReader` in `checkFolder` and the exported helpers (`readPackageVersion`, `toolError`, `run`, `documentErrorMessage`) to test edge paths instead of suppressing coverage.
- Before asking to connect the server to OpenCode, make sure `npm run build` succeeds so `dist/index.js` is up to date.
