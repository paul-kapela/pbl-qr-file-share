/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import basicSsl from "@vitejs/plugin-basic-ssl";

// HTTPS + LAN host so a phone on the same Wi-Fi can open the dev server
// (browsers only allow camera access on secure pages). `--mode http` skips the
// self-signed cert for local automated testing; localhost is secure without it.
export default defineConfig(({ mode }) => ({
  base: "./",
  plugins: mode === "http" ? [preact()] : [preact(), basicSsl()],
  server: { host: true },
  worker: { format: "es" },
  test: { include: ["tests/**/*.test.ts"] },
}));
