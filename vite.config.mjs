import { defineConfig } from "vite";

export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:7681",
      },
      "/ws": {
        target: "ws://127.0.0.1:7681",
        ws: true,
      },
    },
  },
});
