import { defineConfig } from "vitest/config";
import netlify from "@netlify/vite-plugin";

export default defineConfig({
  plugins: [
    netlify({
      edgeFunctions: { enabled: false },
      database: { enabled: false },
    }),
  ],
  build: {
    outDir: "dist",
    sourcemap: false,
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
