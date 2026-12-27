import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const backendPort = process.env.ATA_BACKEND_PORT?.trim() || "4173";
const backendTarget = `http://127.0.0.1:${backendPort}`;
const devSessionToken = process.env.ATA_SESSION_TOKEN?.trim();

function isLocalDevOrigin(origin: string | undefined): boolean {
  if (!origin) {
    return false;
  }
  try {
    const parsed = new URL(origin);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

/**
 * Dev-only plugin that injects `<meta name="ata-token">` into Vite's served `index.html`
 * when `ATA_SESSION_TOKEN` is supplied (e.g. via `make dev`). Never runs during `vite build`.
 */
function devTokenMetaPlugin(): Plugin {
  return {
    name: "ata-dev-token-meta",
    apply: "serve",
    transformIndexHtml(html) {
      if (!devSessionToken) {
        return html;
      }
      return html.replace(
        "</head>",
        `    <meta name="ata-token" content="${devSessionToken}" />\n  </head>`,
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), devTokenMetaPlugin()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: backendTarget,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (proxyReq, req) => {
            const incomingOrigin =
              typeof req.headers.origin === "string" ? req.headers.origin : undefined;
            if (isLocalDevOrigin(incomingOrigin)) {
              proxyReq.setHeader("origin", backendTarget);
            }
          });
        },
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
});
