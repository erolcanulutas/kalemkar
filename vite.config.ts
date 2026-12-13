import { defineConfig } from "vite";

// Served from https://erolcanulutas.github.io/kalemkar/
export default defineConfig({
  base: "/kalemkar/",
  worker: { format: "es" },
});
