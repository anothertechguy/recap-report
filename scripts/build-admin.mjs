#!/usr/bin/env node
/* Builds the editor into dist/admin — on Cloudflare builds only (CF_PAGES=1, or
   FORCE_ADMIN=1 locally). GitHub Pages staging has no login wall and no API, so
   the editor is simply not there. Runs last in `npm run build`. */
import { build } from "vite";
if (!(process.env.CF_PAGES || process.env.FORCE_ADMIN)) {
  console.log("admin: skipped (not a Cloudflare build)");
} else {
  await build({ configFile: "vite.admin.config.ts", logLevel: "warn" });
  console.log("admin: built into dist/admin");
}
