import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Capture build: the real CMT app with Firebase modules swapped for the
// in-memory stubs in ./stubs. Everything else (components, styles, routing,
// service data) is untouched production code.
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");

export default defineConfig({
  root: here,
  publicDir: path.resolve(repo, "public"),
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^firebase\/firestore$/, replacement: path.resolve(here, "stubs/firestore.js") },
      { find: /^firebase\/auth$/, replacement: path.resolve(here, "stubs/auth.js") },
      { find: /^firebase\/messaging$/, replacement: path.resolve(here, "stubs/messaging.js") },
      { find: /^firebase\/functions$/, replacement: path.resolve(here, "stubs/functions.js") },
    ],
  },
  server: { host: "127.0.0.1", port: 5199, strictPort: true, fs: { allow: [repo] } },
  preview: { host: "127.0.0.1", port: 5199, strictPort: true, fs: { allow: [repo] } },
  build: { outDir: path.resolve(repo, "dist-capture"), emptyOutDir: true },
});
