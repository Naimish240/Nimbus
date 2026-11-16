import { defineConfig } from "vite";
import { TanStackRouterVite } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  server: {
    host: "0.0.0.0",
    cors: true,
  },
  resolve: {
    tsconfigPaths: true,
  },
  // Cesium is imported lazily, so name it here: otherwise the dev server discovers it late, re-bundles
  // mid-session and serves a stale copy ("504 Outdated Optimize Dep").
  optimizeDeps: { include: ["cesium"] },
  plugins: [
    tailwindcss(),
    TanStackRouterVite({ target: "react", autoCodeSplitting: true }),
    viteReact(),
  ],
});
