import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 開発中は、手元で動かす Worker（npm run dev:worker）に API と画像を任せる
const worker = "http://localhost:8787";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: {
    fs: { allow: [".."] }, // shared/ を読むため
    proxy: {
      "/api": { target: worker, ws: true },
      "/images": worker,
    },
  },
});
