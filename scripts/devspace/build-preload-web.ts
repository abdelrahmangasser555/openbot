import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const shimPath = resolve(root, "src/main/devspace/web-electron-shim.ts");
const entryPath = resolve(root, "src/preload/index.ts");
const outDir = resolve(root, "out/renderer");

const result = await Bun.build({
  entrypoints: [entryPath],
  outdir: outDir,
  naming: "devspace-preload.js",
  target: "browser",
  format: "iife",
  minify: true,
  define: {
    "process.platform": JSON.stringify(process.platform),
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [
    {
      name: "electron-web-shim",
      setup(build) {
        build.onResolve({ filter: /^electron$/ }, () => ({ path: shimPath }));
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) process.stderr.write(`${String(log)}\n`);
  process.exit(1);
}
process.stdout.write(
  `Built out/renderer/devspace-preload.js: ${result.outputs.map((o) => `${o.path} (${Math.round(o.size / 1024)} KB)`).join(", ")}\n`,
);
