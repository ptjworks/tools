import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const maxPackageBytes = 64 * 1024 * 1024;
const cdnHosts = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com"]);

async function fetchPackage(url, preview) {
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(90_000) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || preview || (hop === 0 && url.hostname !== "github.com")) {
        throw new Error("Unexpected download redirect");
      }
      url = new URL(location, url);
      if (url.protocol !== "https:" || url.port || url.username || url.password || !cdnHosts.has(url.hostname)) {
        throw new Error("Unexpected download host");
      }
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Job package is unavailable (HTTP ${response.status})`);
    }
    return response.body;
  }
  throw new Error("Too many download redirects");
}

async function stage(manifestPath, preview) {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const {schema_version, version, source_as_of, download_url, size_bytes, sha256} = manifest;
  if ((schema_version !== 2 && schema_version !== 3 && !(preview && schema_version === 1)) ||
      !/^[a-f0-9]{64}$/.test(sha256) || version !== sha256.slice(0, 20) ||
      typeof source_as_of !== "string" || !Number.isFinite(Date.parse(source_as_of)) ||
      !Number.isSafeInteger(size_bytes) || size_bytes < 1 || size_bytes > maxPackageBytes) {
    throw new Error("Unsupported job manifest");
  }
  const url = new URL(download_url);
  const releaseUrl = `https://github.com/ptjworks/resume-jobs-data/releases/download/jobs-${version}/jobs.db.gz`;
  const mirrorUrl = `https://jobs.19991107.xyz/jobs-${version}/jobs.db.gz`;
  const allowed = preview
    ? url.protocol === "http:" && url.hostname === "127.0.0.1" && !url.username && !url.password
    : url.href === releaseUrl || url.href === mirrorUrl;
  if (!allowed) throw new Error("Unexpected job package URL");

  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of await fetchPackage(url, preview)) {
    size += chunk.byteLength;
    if (size > size_bytes) throw new Error("Job package is larger than the manifest");
    hash.update(chunk);
  }
  if (size !== size_bytes || hash.digest("hex") !== sha256) {
    throw new Error("Job package integrity check failed");
  }

  const root = preview ? "../dist" : "../public";
  const catalog = schema_version === 3 ? "jobs/v3" : "jobs";
  const destination = fileURLToPath(new URL(`${root}/tools/wangshen-kuaitian/${catalog}/latest.json`, import.meta.url));
  await mkdir(dirname(destination), { recursive: true });
  const pending = destination + `.${process.pid}.tmp`;
  await writeFile(pending, JSON.stringify({schema_version, version, source_as_of, download_url, size_bytes, sha256}, null, 2) + "\n", { flag: "wx" });
  await rename(pending, destination);
  console.log(destination);
}

const args = process.argv.slice(2);
if (args.length < 1 || args.length > 2 || (args.length === 2 && args[1] !== "--preview")) {
  console.error("Usage: node scripts/stage-jobs-manifest.mjs <latest.json> [--preview]");
  process.exitCode = 1;
} else {
  await stage(args[0], args[1] === "--preview");
}
