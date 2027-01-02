import { defineConfig } from "cf/config";

// Landing de OmniCaster: solo archivos estáticos (public/), sin código de servidor.
export default defineConfig({
  worker: {
    name: "omnicaster",
    compatibilityDate: "2026-12-17",
    workersDev: true,
    previewUrls: false,
  },
});
