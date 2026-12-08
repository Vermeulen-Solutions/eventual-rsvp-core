/**
 * Real EmDash admin and Block Kit builds for the adapter tests. Each tested version is fetched
 * once with `npm pack` (the registry's published tarball, checked against its integrity) and kept
 * under node_modules/.cache, so the tests run on exactly what sites install.
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { testedVersions } from "../astro/install.mjs";

/** The admin and Block Kit builds the editor adapters are tested on: the installer's tested list. */
export const adapterMatrix = testedVersions["@emdash-cms/admin"];

const cache = fileURLToPath(new URL("../node_modules/.cache/eventual-host-builds/", import.meta.url));

/** Files of a tarball under `package/`, by relative path. Handles ustar prefixes and pax paths. */
function untar(buffer) {
  const files = new Map();
  let pax = {};
  for (let offset = 0; offset + 512 <= buffer.length;) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1) || "0";
    const prefix = field(345, 155);
    const name = pax.path ?? (prefix ? prefix + "/" : "") + field(0, 100);
    const body = buffer.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      pax = Object.fromEntries(body.toString("utf8").split("\n").filter(Boolean).map(line => {
        const record = line.slice(line.indexOf(" ") + 1), equals = record.indexOf("=");
        return [record.slice(0, equals), record.slice(equals + 1)];
      }));
      continue;
    }
    pax = {};
    if ((type === "0" || type === "\0") && name.startsWith("package/")) files.set(name.slice("package/".length), body);
  }
  return files;
}

/** The directory holding `<name>@<version>`'s published package, fetched on first use. */
export function hostBuild(name, version) {
  if (!/^@emdash-cms\/[a-z-]+$/.test(name) || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a tested host build: ${name}@${version}`);
  const target = join(cache, name.replace("/", "+") + "@" + version);
  if (existsSync(join(target, "package.json"))) return target;
  const download = target + ".download";
  rmSync(download, { recursive: true, force: true });
  mkdirSync(download, { recursive: true });
  // A shell finds npm's .cmd shim on Windows. Running in the download directory keeps paths
  // (which may contain spaces) out of the command line; the spec itself is checked above.
  const output = execSync(`npm pack ${name}@${version} --json --pack-destination .`, {
    cwd: download, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  const [{ filename }] = JSON.parse(output);
  const files = untar(gunzipSync(readFileSync(join(download, filename))));
  for (const [path, body] of files) {
    mkdirSync(dirname(join(download, "package", path)), { recursive: true });
    writeFileSync(join(download, "package", path), body);
  }
  rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  // Publish the finished copy in one step so an interrupted fetch is never read as complete.
  renameSync(join(download, "package"), target);
  rmSync(download, { recursive: true, force: true });
  return target;
}

/** The published version of a fetched build, read from its package.json. */
export function hostBuildVersion(directory) {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).version;
}

/** Every JavaScript module of a build's dist/, as [relative path, source] pairs. */
export function distModules(directory) {
  const dist = join(directory, "dist");
  return readdirSync(dist, { recursive: true })
    .map(path => String(path).replaceAll("\\", "/"))
    .filter(path => path.endsWith(".js"))
    .map(path => [path, readFileSync(join(dist, path), "utf8")]);
}
