import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);

test("a verified package with social jobs replaces the previous manifest at the same URL", async t => {
  const root = await mkdtemp(join(tmpdir(), "jobs-manifests-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts");
  await mkdir(scripts);
  const script = join(scripts, "stage-jobs-manifest.mjs");
  await copyFile(new URL("../scripts/stage-jobs-manifest.mjs", import.meta.url), script);

  const payloads = [Buffer.from("legacy test package"), Buffer.from("social test package")];
  const server = createServer((req, res) => {
    const payload = req.url === "/jobs-v2.db.gz" ? payloads[0] : payloads[1];
    res.writeHead(200, { "Content-Length": payload.length });
    res.end(payload);
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  const liveManifest = join(root, "dist", "tools", "wangshen-kuaitian", "jobs", "latest.json");
  let current;
  for (const [index, payload] of payloads.entries()) {
    const schema_version = index + 2;
    const sha256 = createHash("sha256").update(payload).digest("hex");
    const manifest = {
      schema_version,
      version: sha256.slice(0, 20),
      source_as_of: "2026-12-01T13:13:44Z",
      download_url: `http://127.0.0.1:${server.address().port}/jobs-v${schema_version}.db.gz`,
      size_bytes: payload.length,
      sha256,
    };
    const fixture = join(root, `v${schema_version}.json`);
    await writeFile(fixture, JSON.stringify(manifest));
    await run(process.execPath, [script, fixture, "--preview"]);
    assert.deepEqual(JSON.parse(await readFile(liveManifest, "utf8")), manifest);
    current = manifest;
  }
  const badManifest = join(root, "bad.json");
  await writeFile(badManifest, JSON.stringify({ ...current, size_bytes: current.size_bytes + 1 }));
  await assert.rejects(run(process.execPath, [script, badManifest, "--preview"]), /integrity check failed/);
  assert.deepEqual(JSON.parse(await readFile(liveManifest, "utf8")), current);
});
