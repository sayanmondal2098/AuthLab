import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "./",
  plugins: [react()],
  server: {
    fs: { allow: [".", "../node_modules", "../packages"], deny: [".env", ".env.*", "**/*.env", "**/*.{crt,pem,key}", "**/.git/**", "**/.authlab-remote/**"] },
    proxy: {
      "/api": "http://127.0.0.1:3001",
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
  },
});
