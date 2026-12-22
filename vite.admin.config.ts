import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import tailwindcss from "tailwindcss";
import autoprefixer from "autoprefixer";
import siteTailwind from "./tailwind.config";
import adminDev from "./scripts/admin-dev-plugin.mjs";

// The editor (/admin) is built on its own, into dist/admin, AFTER the public
// site (see "build" in package.json). Keeping it a separate build means the
// editor's code and styles can never add weight to the public pages, and the
// public site never changes because the editor did.
//
// It only ships on Cloudflare (CF_PAGES=1), where the login wall and the API
// (functions/api) exist; `npm run admin` runs it locally against fake storage.
export default defineConfig({
  root: path.resolve(__dirname, "admin"),
  base: "/admin/",
  publicDir: false,
  cacheDir: path.resolve(__dirname, "node_modules/.vite-admin"), // its own cache: the site dev server may be running too
  server: { host: "127.0.0.1", port: 8090 },
  build: { outDir: path.resolve(__dirname, "dist/admin"), emptyOutDir: true },
  css: {
    postcss: {
      plugins: [
        // Same theme as the site, but only the editor's own files are scanned for classes.
        tailwindcss({ ...siteTailwind, content: [path.resolve(__dirname, "admin/index.html"), path.resolve(__dirname, "admin/src/**/*.{ts,tsx}"), path.resolve(__dirname, "content/articles/*.json")] }),
        autoprefixer(),
      ],
    },
  },
  plugins: [react(), process.env.ADMIN_DEV && adminDev()].filter(Boolean),
});
