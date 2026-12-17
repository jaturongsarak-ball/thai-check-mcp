import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  checkFile,
  checkFolder,
  checkText,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_FINDINGS,
  listScripts,
  MAX_FILES_LIMIT,
  MAX_FINDINGS_LIMIT,
  type CheckResult,
  type FileCheckResult,
  type FolderCheckResult,
  type ScriptListResult,
} from "./checker.js";
import { checkDocument, type DocumentCheckResult } from "./documents.js";

export const SERVER_NAME = "thai-check";

export function readPackageVersion(packageJsonUrl: string | URL = new URL("../package.json", import.meta.url)): string {
  try {
    const raw = readFileSync(packageJsonUrl, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "version" in parsed) {
      const version = (parsed as { version?: unknown }).version;
      if (typeof version === "string" && version.length > 0) return version;
    }
  } catch {
    // Fall back to a placeholder when package.json cannot be read.
  }
  return "0.0.0";
}

export const SERVER_VERSION = readPackageVersion();

const maxFindingsSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_FINDINGS_LIMIT)
  .optional()
  .describe(`Maximum findings per text, file, or document (1-${MAX_FINDINGS_LIMIT}, default ${DEFAULT_MAX_FINDINGS}).`);

const maxFilesSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_FILES_LIMIT)
  .optional()
  .describe(`Maximum number of files to scan (1-${MAX_FILES_LIMIT}, default ${DEFAULT_MAX_FILES}).`);

const skipCodeSchema = z
  .boolean()
  .optional()
  .describe(
    "When true, ignore Markdown code: fenced code blocks (backticks or tildes), indented code blocks (four spaces or a tab after a blank line or at the start), and inline code spans (line-scoped, matching backtick runs of equal length).",
  );

const ignoreScriptsSchema = z
  .array(z.string())
  .optional()
  .describe(
    "Script names to ignore, using exact names from list_scripts such as 'Cyrillic', 'Han (CJK)', 'Hangul', 'Arabic', or 'Other'. Matching is case-insensitive; unknown names are rejected with the list of valid names.",
  );

const excludeSchema = z
  .array(z.string())
  .optional()
  .describe(
    "Glob patterns for paths to skip while scanning a folder, for example ['generated', '**/*.min.md']. * and ? match within one path segment, ** matches across segments. Patterns without '/' match file or directory names at any depth; patterns with '/' match the path relative to the scanned root. A trailing '/' or '/**' can target a directory. Matching is case-insensitive.",
  );

const findingSchema = z.object({
  index: z.number().int(),
  line: z.number().int(),
  column: z.number().int(),
  char: z.string(),
  codePoint: z.string(),
  script: z.string(),
  context: z.string(),
});

const checkOutputSchema = z.object({
  ok: z.boolean(),
  characterCount: z.number().int(),
  findingCount: z.number().int(),
  truncated: z.boolean(),
  findings: z.array(findingSchema),
});

const fileOutputSchema = z.object({
  path: z.string(),
  ok: z.boolean(),
  characterCount: z.number().int(),
  findingCount: z.number().int(),
  truncated: z.boolean(),
  findings: z.array(findingSchema),
});

const folderFileSchema = z.object({
  path: z.string(),
  findingCount: z.number().int(),
  truncated: z.boolean(),
  findings: z.array(findingSchema),
});

const folderOutputSchema = z.object({
  ok: z.boolean(),
  root: z.string(),
  scannedFiles: z.number().int(),
  skippedFiles: z.number().int(),
  skippedDirectories: z.number().int(),
  filesWithFindings: z.number().int(),
  truncated: z.boolean(),
  files: z.array(folderFileSchema),
});

const scriptInfoSchema = z.object({
  name: z.string(),
  exampleChar: z.string(),
  codePoint: z.string(),
});

const documentFindingSchema = findingSchema.extend({
  location: z.string(),
});

const documentOutputSchema = z.object({
  ok: z.boolean(),
  path: z.string(),
  format: z.enum(["docx", "xlsx", "pdf"]),
  characterCount: z.number().int(),
  findingCount: z.number().int(),
  truncated: z.boolean(),
  findings: z.array(documentFindingSchema),
  warnings: z.array(z.string()),
});

const scriptListOutputSchema = z.object({
  scripts: z.array(scriptInfoSchema),
});

type IsEqual<Left, Right> = (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right
  ? 1
  : 2
  ? true
  : false;
type Expect<Value extends true> = Value;

// Compile-time guards: if a result type in checker.ts changes, these assertions fail until the Zod schemas match.
export type AssertCheckOutputMatches = Expect<IsEqual<z.infer<typeof checkOutputSchema>, CheckResult>>;
export type AssertFileOutputMatches = Expect<IsEqual<z.infer<typeof fileOutputSchema>, FileCheckResult>>;
export type AssertFolderOutputMatches = Expect<IsEqual<z.infer<typeof folderOutputSchema>, FolderCheckResult>>;
export type AssertScriptListOutputMatches = Expect<IsEqual<z.infer<typeof scriptListOutputSchema>, ScriptListResult>>;
export type AssertDocumentOutputMatches = Expect<IsEqual<z.infer<typeof documentOutputSchema>, DocumentCheckResult>>;

function toolResult<T extends object>(result: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    structuredContent: { ...result } as Record<string, unknown>,
  };
}

export function toolError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify({ ok: false, error: message }) }],
  };
}

export function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    "check_text",
    {
      title: "Check Thai text for foreign script characters",
      description:
        "Scan text and report characters outside Thai script, ASCII, and common punctuation (for example Cyrillic, Chinese, Japanese, Korean, or Arabic characters). Returns each finding with line, column, code point, script name, and context. Supports skip_code for Markdown, ignore_scripts to allow chosen scripts (validated against list_scripts), and the markers <!-- thai-check-ignore-next-line --> and <!-- thai-check-ignore-file -->.",
      inputSchema: {
        text: z.string().describe("The text to scan."),
        max_findings: maxFindingsSchema,
        skip_code: skipCodeSchema,
        ignore_scripts: ignoreScriptsSchema,
      },
      outputSchema: checkOutputSchema,
    },
    async ({ text, max_findings, skip_code, ignore_scripts }) => {
      try {
        const result = checkText(text, {
          maxFindings: max_findings,
          skipCode: skip_code,
          ignoreScripts: ignore_scripts,
        });
        return toolResult(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "check_file",
    {
      title: "Check a text file for foreign script characters",
      description:
        "Read a UTF-8 text file (relative to the working directory or absolute, up to 1 MiB) and report characters outside Thai script, ASCII, and common punctuation. Supports skip_code for Markdown, ignore_scripts to allow chosen scripts, and the ignore markers.",
      inputSchema: {
        path: z.string().describe("Path to the file to scan. Relative paths resolve from the server working directory."),
        max_findings: maxFindingsSchema,
        skip_code: skipCodeSchema,
        ignore_scripts: ignoreScriptsSchema,
      },
      outputSchema: fileOutputSchema,
    },
    async ({ path: filePath, max_findings, skip_code, ignore_scripts }) => {
      try {
        const result = await checkFile(filePath, {
          maxFindings: max_findings,
          skipCode: skip_code,
          ignoreScripts: ignore_scripts,
        });
        return toolResult(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "check_folder",
    {
      title: "Scan a folder of text files for foreign script characters",
      description:
        "Recursively scan a folder for text files matching the chosen extensions, skipping common generated directories, files matched by exclude patterns, and binary or oversized files. Returns a summary plus findings for every file with problems. Supports skip_code for Markdown, ignore_scripts to allow chosen scripts, and the ignore markers.",
      inputSchema: {
        path: z
          .string()
          .optional()
          .describe("Directory to scan, relative to the server working directory or absolute. Defaults to '.'."),
        extensions: z
          .array(z.string())
          .optional()
          .describe(
            "File extensions to include, for example ['.md', '.txt']. Defaults to a built-in list of common text and code extensions.",
          ),
        exclude: excludeSchema,
        max_findings: maxFindingsSchema,
        max_files: maxFilesSchema,
        skip_code: skipCodeSchema,
        ignore_scripts: ignoreScriptsSchema,
      },
      outputSchema: folderOutputSchema,
    },
    async ({ path: folderPath, extensions, exclude, max_findings, max_files, skip_code, ignore_scripts }) => {
      try {
        const result = await checkFolder(folderPath ?? ".", {
          extensions,
          exclude,
          maxFiles: max_files,
          maxFindings: max_findings,
          skipCode: skip_code,
          ignoreScripts: ignore_scripts,
        });
        return toolResult(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "check_document",
    {
      title: "Check a DOCX, XLSX, or PDF document for foreign script characters",
      description:
        "Extract text from a .docx, .xlsx, or .pdf file (up to 20 MiB) and report characters outside Thai script, ASCII, and common punctuation. Supports ignore_scripts to allow chosen scripts (validated against list_scripts). Each finding includes a location: 'body' for DOCX, the worksheet name for XLSX, or 'page N' for PDF. PDFs must have a text layer; scanned image-only pages are not OCR'd, and warnings report any PDF pages without text or documents with no extracted text.",
      inputSchema: {
        path: z
          .string()
          .describe("Path to the document to scan. Relative paths resolve from the server working directory. Supported extensions: .docx, .xlsx, .pdf."),
        max_findings: maxFindingsSchema,
        ignore_scripts: ignoreScriptsSchema,
      },
      outputSchema: documentOutputSchema,
    },
    async ({ path: documentPath, max_findings, ignore_scripts }) => {
      try {
        const result = await checkDocument(documentPath, {
          maxFindings: max_findings,
          ignoreScripts: ignore_scripts,
        });
        return toolResult(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "list_scripts",
    {
      title: "List valid script names for ignore_scripts",
      description:
        "List every script name that findings can report, with an example character and its code point. Use these exact names in ignore_scripts.",
      outputSchema: scriptListOutputSchema,
    },
    async () => toolResult(listScripts()),
  );

  return server;
}
