import { defineConfig } from "vitest/config";
// Each entry is built to a fixed filename in dist/ so manifest.json can reference it.
// Keep entries free of shared imports: content scripts cannot load ES module chunks.
export default defineConfig({
  test: { environment: "jsdom" },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        popup: "src/popup/popup.html",
        background: "src/background/background.ts",
        content: "src/content/content.ts",
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
});
