import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import JSZip from "jszip";
import { run } from "./entry.js";
import { readPackageVersion, toolError } from "./server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, "index.js");
const packageJson = JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8")) as { version: string };
const CYRILLIC = String.fromCodePoint(0x0432);

async function makeDocx(text: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function withClient(run: (client: Client) => Promise<void>): Promise<void> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    cwd: here,
    stderr: "ignore",
  });
  const client = new Client({ name: "thai-check-test", version: "0.1.0" });
  await client.connect(transport);
  try {
    await run(client);
  } finally {
    await client.close();
  }
}

function firstText(result: unknown): string {
  const content = (result as { content?: unknown }).content;
  assert.ok(Array.isArray(content) && content.length > 0, "expected content array");
  const first = content[0] as { type?: unknown; text?: unknown };
  assert.equal(first.type, "text");
  assert.equal(typeof first.text, "string");
  return first.text as string;
}

test("server reports the package version and lists five tools with output schemas", async () => {
  await withClient(async (client) => {
    assert.equal(client.getServerVersion()?.version, packageJson.version);
    const listed = await client.listTools();
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      ["check_document", "check_file", "check_folder", "check_text", "list_scripts"],
    );
    for (const tool of listed.tools) {
      assert.ok(tool.outputSchema, `expected an outputSchema for ${tool.name}`);
    }
  });
});

test("list_scripts returns valid names with examples that classify to the same script", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({ name: "list_scripts", arguments: {} });
    assert.notEqual((result as { isError?: unknown }).isError, true);
    const payload = JSON.parse(firstText(result)) as {
      scripts: Array<{ name: string; exampleChar: string; codePoint: string }>;
    };
    assert.deepEqual((result as { structuredContent?: unknown }).structuredContent, payload);
    const cyrillic = payload.scripts.find((script) => script.name === "Cyrillic");
    assert.equal(cyrillic?.codePoint, "U+0432");
    assert.ok(payload.scripts.some((script) => script.name === "Han (CJK)"));
    assert.ok(payload.scripts.some((script) => script.name === "Hangul"));
    assert.ok(payload.scripts.some((script) => script.name === "Other"));
  });
});

test("check_text rejects unknown ignore_scripts names with the valid list", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({
      name: "check_text",
      arguments: { text: "ok", ignore_scripts: ["Cyrilic"] },
    });
    assert.equal((result as { isError?: unknown }).isError, true);
    const payload = JSON.parse(firstText(result));
    assert.equal(payload.ok, false);
    assert.match(payload.error, /Unknown script name in ignore_scripts: "Cyrilic"/);
    assert.match(payload.error, /Cyrillic/);
    assert.match(payload.error, /Han \(CJK\)/);
  });
});

test("check_text returns matching text and structuredContent with options", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({
      name: "check_text",
      arguments: { text: `ok ${CYRILLIC} bad` },
    });
    assert.notEqual((result as { isError?: unknown }).isError, true);
    const payload = JSON.parse(firstText(result));
    assert.equal(payload.ok, false);
    assert.equal(payload.findingCount, 1);
    assert.equal(payload.findings[0].script, "Cyrillic");
    assert.equal(payload.findings[0].codePoint, "U+0432");
    assert.deepEqual((result as { structuredContent?: unknown }).structuredContent, payload);

    const masked = await client.callTool({
      name: "check_text",
      arguments: { text: `    ${CYRILLIC}\n\`${CYRILLIC}\``, skip_code: true },
    });
    assert.equal(JSON.parse(firstText(masked)).ok, true);

    const ignored = await client.callTool({
      name: "check_text",
      arguments: { text: CYRILLIC, ignore_scripts: ["cyrillic"] },
    });
    assert.equal(JSON.parse(firstText(ignored)).ok, true);

    const marked = await client.callTool({
      name: "check_text",
      arguments: { text: `<!-- thai-check-ignore-next-line -->\n${CYRILLIC}` },
    });
    assert.equal(JSON.parse(firstText(marked)).ok, true);
  });
});

test("check_file reports missing files with isError and honours skip_code on Markdown", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-file-"));
  try {
    let missing: unknown = undefined;
    await withClient(async (client) => {
      missing = await client.callTool({
        name: "check_file",
        arguments: { path: "missing-file-for-thai-check-test.txt" },
      });
    });
    assert.equal((missing as { isError?: unknown }).isError, true);
    const payload = JSON.parse(firstText(missing));
    assert.equal(payload.ok, false);
    assert.match(payload.error, /File not found/);
    assert.equal((missing as { structuredContent?: unknown }).structuredContent, undefined);

    const markdown = path.join(dir, "doc.md");
    await writeFile(markdown, `Intro \`${CYRILLIC}\` ok\n\n    ${CYRILLIC}\n`, "utf8");
    await withClient(async (client) => {
      const strictResult = await client.callTool({ name: "check_file", arguments: { path: markdown } });
      assert.equal(JSON.parse(firstText(strictResult)).findingCount, 2);
      const skippedResult = await client.callTool({
        name: "check_file",
        arguments: { path: markdown, skip_code: true },
      });
      assert.equal(JSON.parse(firstText(skippedResult)).ok, true);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("check_folder scans a directory over stdio, honours exclude, and rejects a blank path", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-server-"));
  try {
    await writeFile(path.join(dir, "bad.md"), `ok ${CYRILLIC}`, "utf8");
    await writeFile(path.join(dir, "good.md"), "ok", "utf8");
    await withClient(async (client) => {
      const result = await client.callTool({ name: "check_folder", arguments: { path: dir } });
      assert.notEqual((result as { isError?: unknown }).isError, true);
      const payload = JSON.parse(firstText(result));
      assert.equal(payload.ok, false);
      assert.equal(payload.scannedFiles, 2);
      assert.equal(payload.skippedDirectories, 0);
      assert.equal(payload.filesWithFindings, 1);
      assert.equal(payload.files[0].path, "bad.md");
      assert.equal(payload.files[0].findingCount, 1);
      assert.deepEqual((result as { structuredContent?: unknown }).structuredContent, payload);

      const excluded = await client.callTool({
        name: "check_folder",
        arguments: { path: dir, exclude: ["bad.md"] },
      });
      const excludedPayload = JSON.parse(firstText(excluded));
      assert.equal(excludedPayload.ok, true);
      assert.equal(excludedPayload.scannedFiles, 1);

      const defaultPath = await client.callTool({ name: "check_folder", arguments: {} });
      assert.notEqual((defaultPath as { isError?: unknown }).isError, true);
      const defaultPayload = JSON.parse(firstText(defaultPath));
      assert.equal(defaultPayload.ok, true);
      assert.ok(defaultPayload.scannedFiles >= 1);

      const blank = await client.callTool({ name: "check_folder", arguments: { path: "   " } });
      assert.equal((blank as { isError?: unknown }).isError, true);
      assert.match(JSON.parse(firstText(blank)).error, /path must not be empty/);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("check_document scans a DOCX over stdio and rejects unsupported extensions", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-document-"));
  try {
    const docx = path.join(dir, "doc.docx");
    await writeFile(docx, await makeDocx(`ok ${CYRILLIC}`));
    await withClient(async (client) => {
      const result = await client.callTool({ name: "check_document", arguments: { path: docx } });
      assert.notEqual((result as { isError?: unknown }).isError, true);
      const payload = JSON.parse(firstText(result));
      assert.equal(payload.ok, false);
      assert.equal(payload.format, "docx");
      assert.equal(payload.findingCount, 1);
      assert.equal(payload.findings[0].location, "body");
      assert.equal(payload.findings[0].script, "Cyrillic");
      assert.equal(payload.findings[0].codePoint, "U+0432");
      assert.deepEqual(payload.warnings, []);
      assert.deepEqual((result as { structuredContent?: unknown }).structuredContent, payload);

      const ignored = await client.callTool({
        name: "check_document",
        arguments: { path: docx, ignore_scripts: ["Cyrillic"] },
      });
      assert.equal(JSON.parse(firstText(ignored)).ok, true);

      const unsupported = await client.callTool({ name: "check_document", arguments: { path: "notes.txt" } });
      assert.equal((unsupported as { isError?: unknown }).isError, true);
      assert.match(JSON.parse(firstText(unsupported)).error, /Unsupported document extension: \.txt/);
      assert.equal((unsupported as { structuredContent?: unknown }).structuredContent, undefined);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("readPackageVersion reads valid manifests and falls back to 0.0.0", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "thai-check-pkg-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const write = async (name: string, content: string): Promise<string> => {
    const file = path.join(dir, name);
    await writeFile(file, content, "utf8");
    return file;
  };

  assert.equal(readPackageVersion(await write("good.json", JSON.stringify({ version: "1.2.3" }))), "1.2.3");
  assert.equal(readPackageVersion(await write("null.json", "null")), "0.0.0");
  assert.equal(readPackageVersion(await write("number.json", "5")), "0.0.0");
  assert.equal(readPackageVersion(await write("empty-object.json", "{}")), "0.0.0");
  assert.equal(readPackageVersion(await write("number-version.json", JSON.stringify({ version: 5 }))), "0.0.0");
  assert.equal(readPackageVersion(await write("empty-version.json", JSON.stringify({ version: "" }))), "0.0.0");
  assert.equal(readPackageVersion(await write("invalid.json", "{")), "0.0.0");
  assert.equal(readPackageVersion(path.join(dir, "missing.json")), "0.0.0");
});

test("toolError formats Error and non-Error values", () => {
  const fromError = toolError(new Error("boom"));
  assert.equal(fromError.isError, true);
  assert.deepEqual(JSON.parse(firstText(fromError)), { ok: false, error: "boom" });

  const fromString = toolError("plain failure");
  assert.equal(fromString.isError, true);
  assert.deepEqual(JSON.parse(firstText(fromString)), { ok: false, error: "plain failure" });
});

test("run reports fatal errors and exits with code 1", async () => {
  const errors: unknown[][] = [];
  const exits: Array<number | string | undefined> = [];
  const originalError = console.error;
  const originalExit = process.exit;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  process.exit = ((code?: number) => {
    exits.push(code);
  }) as unknown as typeof process.exit;
  try {
    run(() => Promise.reject(new Error("boom")));
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  } finally {
    console.error = originalError;
    process.exit = originalExit;
  }
  assert.equal(exits.length, 1);
  assert.equal(exits[0], 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.[0], "[thai-check] Fatal error:");
});
