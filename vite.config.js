import { defineConfig } from "vite";
import fs from "node:fs";
import { join, resolve } from "node:path";

const web = resolve(import.meta.dirname, "web");

/**
 * Dev only: runs the real API (server/app.js, file storage in ./data) inside the
 * Vite dev server and mimics the production rewrites (/dilna, /<gift-code>).
 */
function devApi() {
  return {
    name: "xd-dev-api",
    apply: "serve",
    async configureServer(server) {
      const { loadEnv } = await import("./server/env.js");
      loadEnv();
      process.env.STORAGE ??= "fs";
      if (!process.env.APP_SECRET) {
        process.env.APP_SECRET = "dev-only-secret-not-for-production";
        server.config.logger.warn("\n  ⚠ APP_SECRET není v .env – pro vývoj použiju dočasný. Na produkci ho nastav.\n");
      }
      const { handleApi, pageFor } = await import("./server/node-adapter.js");
      server.middlewares.use(async (req, res, next) => {
        const { pathname } = new URL(req.url, "http://x");
        if (pathname.startsWith("/api/")) {
          try { await handleApi(req, res); } catch (e) { next(e); }
          return;
        }
        const page = pageFor(pathname);
        if (page && pathname !== "/") req.url = page;
        next();
      });
    }
  };
}

/**
 * Link previews (Messenger, WhatsApp, Facebook…) want an absolute og:image URL.
 * The site's address comes from APP_URL, or on Vercel from its production domain;
 * without either the image stays relative (most apps still resolve it).
 */
function sharePreview() {
  const site = (process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "")).replace(/\/+$/, "");
  return {
    name: "xd-share-preview",
    transformIndexHtml(html) {
      return html.replaceAll("%SITE%/", site ? `${site}/` : "./");
    }
  };
}

/**
 * The trial workshop runs server/app.js inside the browser. Its Node-only helpers are swapped
 * for browser stand-ins, only in the web bundle (the real server never goes through Vite).
 */
function browserBackend() {
  const swap = { "./security.js": "security.js", "./push.js": "push.js" };
  return {
    name: "xd-browser-backend",
    enforce: "pre",
    resolveId(source, importer) {
      if (swap[source] && importer && /[\\/]server[\\/]app\.js$/.test(importer.split("?")[0])) return resolve(web, "assets/local", swap[source]);
      return null;
    }
  };
}

/**
 * Files pdf.js fetches when a voucher needs them: fonts the PDF doesn't carry, decoders of rarer image formats.
 * They go to assets/pdfjs-<version>/ (that folder is cached for a year, so the version belongs in the name).
 */
function pdfFiles() {
  const dir = resolve(import.meta.dirname, "node_modules/pdfjs-dist");
  const base = `assets/pdfjs-${JSON.parse(fs.readFileSync(join(dir, "package.json"), "utf8")).version}/`;
  const files = ["standard_fonts", "wasm", "iccs"].flatMap(d => fs.readdirSync(join(dir, d)).map(f => `${d}/${f}`));
  return {
    name: "xd-pdf-files",
    config: () => ({ define: { __PDFJS_FILES__: JSON.stringify(base) } }),
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = files.find(f => req.url.split("?")[0] === `/${base}${f}`);
        if (f) fs.createReadStream(join(dir, f)).pipe(res); else next();
      });
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: "asset", fileName: base + f, source: fs.readFileSync(join(dir, f)) });
    }
  };
}

export default defineConfig({
  root: web,
  base: "./",                 // relative asset URLs → works in a sub-folder on PHP hosting too
  appType: "mpa",
  plugins: [devApi(), sharePreview(), browserBackend(), pdfFiles()],
  worker: { format: "es" },
  build: {
    outDir: resolve(import.meta.dirname, process.env.XD_OUT || "dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(web, "index.html"),
        admin: resolve(web, "admin.html")
      }
    }
  },
  server: { port: 5173, fs: { allow: [import.meta.dirname] } }
});
