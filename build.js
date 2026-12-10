// Bundles the wallet pages (NEAR Wallet Selector, Reown AppKit) into src/web/public/dist, then builds the docs.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

const out = "src/web/public/dist";
mkdirSync(out, { recursive: true });
await build({
  entryPoints: { pay: "src/web/src/pay-logic.ts", fund: "src/web/src/fund.ts", claim: "src/web/src/claim.ts", recover: "src/web/src/recover.ts", passkey: "src/web/src/passkey.ts", approve: "src/web/src/approve.ts", recovery: "src/web/src/recovery.ts", moopit: "src/features/moopit/web/entry.tsx", voice: "src/web/src/voice.ts" },
  bundle: true, minify: true, format: "iife", platform: "browser", target: "es2022",
  outdir: out,
  jsx: "automatic",
  define: { global: "globalThis", "process.env.NODE_ENV": '"production"', __MOOPIT_API_BASE__: JSON.stringify(process.env.MOOPIT_API_URL ?? "") },
  alias: { buffer: "buffer/", util: "util/" },
  inject: ["src/web/src/shim.js"],
  logLevel: "info",
});
// moopit styles: Tailwind scans the feature's own files and writes one stylesheet next to the bundle.
const css = spawnSync(process.execPath, ["node_modules/@tailwindcss/cli/dist/index.mjs", "-i", "src/features/moopit/web/moopit.css", "-o", `${out}/moopit.css`, "--minify"], { stdio: "inherit" });
if (css.status !== 0) process.exit(css.status ?? 1);
copyFileSync("node_modules/@near-wallet-selector/modal-ui/styles.css", `${out}/modal-ui.css`);
copyFileSync("src/web/public/assets/moopay-logo.png", `${out}/moopay-logo.png`);
copyFileSync("src/web/public/assets/favicon.png", `${out}/favicon.png`);
const docs = spawnSync(process.execPath, ["scripts/build-docs.mjs"], { stdio: "inherit" });
if (docs.status !== 0) process.exit(docs.status ?? 1);
