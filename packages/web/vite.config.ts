import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const daemonHost = process.env.HANDO_HOST || "127.0.0.1";
const daemonPort = Number(process.env.HANDO_PORT || "4310");

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom", "@emotion/react", "@emotion/styled"],
  },
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "@emotion/react",
      "@emotion/styled",
      "@mui/material",
    ],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("/node_modules/")) {
            return undefined;
          }

          if (id.includes("/node_modules/@xterm/")) {
            return "vendor-xterm";
          }

          if (
            id.includes("/node_modules/react/") ||
            id.includes("/node_modules/react-dom/") ||
            id.includes("/node_modules/scheduler/")
          ) {
            return "vendor-react";
          }

          if (id.includes("/node_modules/@mui/icons-material/")) {
            return "vendor-mui-icons";
          }

          if (
            id.includes("/node_modules/@mui/") ||
            id.includes("/node_modules/@emotion/") ||
            id.includes("/node_modules/@popperjs/") ||
            id.includes("/node_modules/stylis/") ||
            id.includes("/node_modules/react-transition-group/") ||
            id.includes("/node_modules/clsx/") ||
            id.includes("/node_modules/prop-types/") ||
            id.includes("/node_modules/react-is/")
          ) {
            return "vendor-mui";
          }

          if (
            id.includes("/node_modules/react-markdown/") ||
            id.includes("/node_modules/remark-") ||
            id.includes("/node_modules/rehype-") ||
            id.includes("/node_modules/unified/") ||
            id.includes("/node_modules/micromark") ||
            id.includes("/node_modules/mdast-") ||
            id.includes("/node_modules/hast-") ||
            id.includes("/node_modules/unist-") ||
            id.includes("/node_modules/vfile") ||
            id.includes("/node_modules/estree-") ||
            id.includes("/node_modules/property-information/") ||
            id.includes("/node_modules/character-entities") ||
            id.includes("/node_modules/decode-named-character-reference/") ||
            id.includes("/node_modules/markdown-table/") ||
            id.includes("/node_modules/space-separated-tokens/") ||
            id.includes("/node_modules/comma-separated-tokens/")
          ) {
            return "vendor-markdown";
          }

          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4311,
    proxy: {
      "/api": {
        target: `http://${daemonHost}:${daemonPort}`,
        changeOrigin: true,
      },
      "/ws": {
        target: `ws://${daemonHost}:${daemonPort}`,
        ws: true,
      },
    },
  },
});
