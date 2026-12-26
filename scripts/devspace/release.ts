import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { DEVSPACE_ASSISTANT_APP_NAME } from "../../src/main/devspace/brand";
import { DEVSPACE_RELEASE } from "../../src/main/devspace/release";

const root = resolve(import.meta.dirname, "../..");

function option(name: string): string {
  const index = process.argv.indexOf(name);
  if (index < 0) return "";
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value.`);
  return value;
}

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

const channel = option("--channel") || DEVSPACE_RELEASE.channel;
if (!DEVSPACE_RELEASE.updates.channels.some((item) => item === channel))
  throw new Error("--channel must be stable, beta, or canary.");

const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
if (pkg.version !== DEVSPACE_RELEASE.upstreamVersion)
  throw new Error(`The DevSpace release metadata does not match the ${DEVSPACE_ASSISTANT_APP_NAME} package version.`);

function git(args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

const artifacts = [];
for (let index = 0; index < process.argv.length; index += 1) {
  if (process.argv[index] !== "--artifact") continue;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error("--artifact needs a file path.");
  const path = resolve(value);
  const info = statSync(path);
  if (!info.isFile()) throw new Error(`Artifact is not a file: ${value}`);
  artifacts.push({
    name: basename(path),
    size: info.size,
    sha256: await sha256(path),
    platform: option("--platform") || process.platform,
    arch: option("--arch") || process.arch,
  });
}

const imageDigest = option("--image-digest");
if (imageDigest && !/^sha256:[a-f0-9]{64}$/.test(imageDigest))
  throw new Error("--image-digest must be sha256:<64 hex characters>.");

const commit = git(["rev-parse", "HEAD"]);
const manifest = {
  ...DEVSPACE_RELEASE,
  channel,
  commit,
  dirty: git(["status", "--porcelain", "--untracked-files=no"]).length > 0,
  imageReference: imageDigest
    ? `${DEVSPACE_RELEASE.image}@${imageDigest}`
    : `${DEVSPACE_RELEASE.image}:${DEVSPACE_RELEASE.version}`,
  artifacts,
  adminRelease: {
    appId: DEVSPACE_RELEASE.appId,
    version: DEVSPACE_RELEASE.version,
    channel,
    notes:
      option("--notes") ||
      `${DEVSPACE_ASSISTANT_APP_NAME} for DevSpace with pooled and personal subscriptions and G3 Code.`,
  },
};
const output = `${JSON.stringify(manifest, null, 2)}\n`;
const destination = option("--output");
if (destination) {
  const path = resolve(destination);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, output);
  renameSync(temporary, path);
} else process.stdout.write(output);
