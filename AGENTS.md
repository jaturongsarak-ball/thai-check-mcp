# Project instructions

## Commands

- Install: `npm install`
- Build: `npm run build`
- Typecheck: `npm run typecheck`
- Test: `npm test` (builds first, then runs Node's built-in test runner on the compiled test files `dist/checker.test.js` and `dist/server.test.js`)
- Test with coverage: `npm run test:coverage` (same run with Node's built-in coverage report)
- Run the server over stdio: `npm start` (built output) or `npm run dev` (tsx, for development)

## Architecture

- `src/index.ts`: executable entry point. It carries the shebang used by `bin` and only calls `run(main)` from `entry.ts`; keep it this thin.
- `src/entry.ts`: `main()` connects the MCP server to stdio, `handleFatal()` logs to stderr and exits with code 1, and `run(start)` wires `start().catch(...)` to `handleFatal`. Keeping this out of `index.ts` lets tests import it without starting stdio.
- `src/server.ts`: registers the MCP tools (`check_text`, `check_file`, `check_folder`, `list_scripts`) with Zod input schemas where applicable and output schemas for every tool, reads the package version from `package.json` (`readPackageVersion`), exposes `toolError` for tests, and holds the compile-time assertions that tie the Zod output schemas to the TypeScript result types.
- `src/checker.ts`: pure detection logic, allowed punctuation set, script ranges and samples (`listScripts`), Markdown code masking (fenced, indented, inline), ignore markers, allowed-roots check, exclude globs, folder walking, and file reading. `checkFolder` accepts an optional `FolderReader` parameter (defaults to `fs.readdir` and `fs.readFile`) so tests can simulate unreadable directories, unreadable files, and non-file entries deterministically. No MCP imports here.
- `src/*.test.ts`: node:test tests. `checker.test.ts` covers unit behavior; `server.test.ts` spawns `dist/index.js` and talks to it over stdio with the MCP client, and also unit-tests `entry.ts` and the exported helpers.

## Conventions

- ESM with `"type": "module"`; relative imports use `.js` extensions (NodeNext resolution).
- Strict TypeScript with `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, and `noFallthroughCasesInSwitch`. Keep `checker.ts` free of MCP or transport dependencies.
- With stdio transport, stdout is reserved for JSON-RPC. Log only to stderr (`console.error`).
- Allowed characters are Thai script (U+0E00-U+0E7F), ASCII, and the punctuation listed in `ALLOWED_PUNCTUATION`. Every other character is reported as a finding unless its script is listed in `ignoreScripts` or it sits inside Markdown code when `skipCode` is true.
- `ignoreScripts` names are validated against `SCRIPT_SAMPLES`; unknown names throw an error listing the valid names. Keep `SCRIPT_SAMPLES` complete for every name used in `SCRIPT_RANGES` plus `Other`, and keep `listScripts` examples classifying to their own name.
- `skipCode` masks fenced code blocks (backticks or tildes), indented code blocks (four spaces or a tab after a blank line or at the start), and line-scoped inline code spans matched by equal-length backtick runs. This approximates CommonMark and is documented as such in the README.
- Ignore markers `<!-- thai-check-ignore-next-line -->` and `<!-- thai-check-ignore-file -->` are handled in `checkText` before any findings are collected.
- `checkFile` and `checkFolder` reject blank paths. When `THAI_CHECK_ALLOWED_ROOTS` is set, both reject resolved paths outside the listed roots before touching the filesystem.
- `checkFolder` skips directories in `SKIP_DIRECTORIES`, files matched by `exclude` globs (`*`, `**`, `?`; matching is case-insensitive; patterns without `/` match names at any depth; patterns with `/` match paths relative to root), files over 1 MiB, and binary files. It returns only files with findings, counts nested unreadable directories in `skippedDirectories`, and throws if the root directory cannot be read. Entry names are sorted by code unit for determinism.
- Every tool declares an `outputSchema` and returns both pretty-printed JSON text in `content` and the same object in `structuredContent`. Error results set `isError: true` and skip `structuredContent`. The `Assert*OutputMatches` types in `server.ts` must keep compiling whenever result types change.
- Keep tests deterministic and offline; do not require network access.

## Do not touch

- Do not edit `node_modules/` or `dist/` by hand; regenerate `dist/` with `npm run build`. Both directories are gitignored.
- Secrets or `.env` files (none should be added to this repository).

## Verification

- After changing code, run `npm run typecheck` and `npm test`.
- Keep line, branch, and function coverage at 100% (`npm run test:coverage`). Use the injectable `FolderReader` in `checkFolder` and the exported helpers (`readPackageVersion`, `toolError`, `run`) to test edge paths instead of suppressing coverage.
- Before asking to connect the server to OpenCode, make sure `npm run build` succeeds so `dist/index.js` is up to date.
