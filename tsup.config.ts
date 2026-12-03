import { defineConfig } from "tsup";

export default defineConfig({
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    target: "node20",
    platform: "node",
    dts: true,
    clean: true,
    sourcemap: true,
    // The package has both a default and named exports; CommonJS users read
    // them as properties: const { Compressor } = require("@compressor-app/sdk").
    cjsInterop: false
});
