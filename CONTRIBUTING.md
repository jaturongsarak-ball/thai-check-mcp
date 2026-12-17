# Contributing to thai-check MCP

Thanks for taking the time to improve thai-check MCP. Bug reports, feature ideas, documentation fixes, and pull requests are welcome.

## Reporting issues

Open an issue using the bug report or feature request template. Include the MCP tool name, arguments, expected and actual output, OS, Node.js version, and client version. Do not paste secrets, API keys, or private document contents; redact them first.

For bugs, a minimal reproduction helps: a short text snippet, a small generated document, or exact MCP tool arguments. If a document triggers the problem, say which format it is (`.docx`, `.xlsx`, or `.pdf`) and how it was created when possible.

## Development setup

Requires Node.js 22 or newer.

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run test:coverage
```

`npm test` builds first and runs the compiled tests with Node's built-in test runner. Keep tests deterministic and offline: generate fixtures in tests instead of downloading files or calling external services. The test suite must keep 100% coverage for lines, branches, and functions.

## Project layout

- `src/index.ts`, `src/entry.ts`: stdio entry point and fatal-error handling.
- `src/server.ts`: registers MCP tools, Zod schemas, and the compile-time output schema assertions.
- `src/checker.ts`: text detection logic, ignore markers, Markdown code masking, exclude globs, folder walking, file reading, and allowed-roots checks. Keep it free of MCP and document-parser dependencies.
- `src/documents.ts`: `check_document` extraction for DOCX, XLSX, and PDF plus `location` and `warnings` aggregation. Parsers are loaded with dynamic `import()` so server startup stays light.
- `src/*.test.ts`: unit and stdio integration tests; `server.test.ts` spawns `dist/index.js` and talks to it with the MCP client.

More details for automated agents live in `AGENTS.md`.

## Coding guidelines

- Use ESM imports with `.js` extensions and follow the existing strict TypeScript style.
- Keep stdout reserved for MCP JSON-RPC. Log only to stderr.
- Make the smallest focused change that solves the problem; avoid unrelated refactors or new dependencies without a clear need.
- Add or update tests for behavior changes. For document parser edge cases, add generated fixtures to `documents.test.ts` rather than relying on network access.
- Update `README.md`, `README.th.md`, and `AGENTS.md` when a tool, option, output field, or requirement changes. Keep both READMEs in sync.
- Never commit secrets, `.env` files, credentials, or private documents.

## Pull requests

1. Open an issue first for larger behavior changes so the approach can be discussed.
2. Keep each pull request focused and describe what changed, why, and which commands you ran.
3. Make sure `npm run typecheck`, `npm test`, and `npm run test:coverage` pass locally; CI runs them on Ubuntu and Windows with Node.js 22 and 24.
4. Be responsive to review feedback and keep discussions respectful.

By contributing, you agree that your contributions are licensed under the MIT License (see [LICENSE](LICENSE)).
