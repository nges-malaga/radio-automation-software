import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { renameSync, existsSync } from "node:fs";

// Mando para el iPad: la interfaz de Studio (consola, plugins, directo) en el
// navegador. La sirve el propio Studio en la red del estudio (/mando/), y las
// órdenes van a su ventana principal por el puente de eventos (src/mando/).
// Va dentro de dist/ para que se empaquete con la aplicación.
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const outDir = r("./dist/mando");

export default defineConfig({
  base: "/mando/",
  plugins: [
    react(),
    {
      name: "mando-index",
      closeBundle() {
        const from = `${outDir}/mando.html`;
        if (existsSync(from)) renameSync(from, `${outDir}/index.html`);
      },
    },
  ],
  define: { "import.meta.env.VITE_MANDO": JSON.stringify("1") },
  resolve: {
    alias: [
      { find: "@tauri-apps/api/core", replacement: r("./src/mando/shim/core.ts") },
      { find: "@tauri-apps/api/event", replacement: r("./src/mando/shim/event.ts") },
      { find: "@tauri-apps/api/window", replacement: r("./src/mando/shim/window.ts") },
      { find: "@tauri-apps/api/webviewWindow", replacement: r("./src/mando/shim/webviewWindow.ts") },
      { find: "@tauri-apps/plugin-dialog", replacement: r("./src/mando/shim/dialog.ts") },
      { find: "@tauri-apps/plugin-process", replacement: r("./src/mando/shim/process.ts") },
      { find: "@tauri-apps/plugin-updater", replacement: r("./src/mando/shim/updater.ts") },
    ],
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: "safari15",
    sourcemap: false,
    rollupOptions: { input: r("./mando.html") },
  },
});
