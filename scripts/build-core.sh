#!/usr/bin/env bash
# Builds crates/pdf-core to WASM (ES module) and copies it plus the pinned PDFium WASM into
# public/engine/. PDFium's Emscripten script is wrapped as an ES module (pdfium.mjs) so the
# engine can run as a module worker: config comes in via globalThis.__PDFIUM_CONFIG__.
set -euo pipefail
cd "$(dirname "$0")/.."
PROFILE="${1:---release}"
wasm-pack build crates/pdf-core --target web "$PROFILE" --out-dir ../../target/pkg --no-typescript --no-pack
mkdir -p public/engine
rm -f public/engine/pdfium.js
cp target/pkg/pdf_core.js target/pkg/pdf_core_bg.wasm public/engine/
cp vendor/pdfium-wasm/lib/pdfium.wasm public/engine/
{
  echo 'var Module = globalThis.__PDFIUM_CONFIG__;'
  cat vendor/pdfium-wasm/lib/pdfium.js
  echo
  echo 'export default Module;'
  # pdfium-render finds the function table via Module.wasmExports, which this build keeps private.
  echo 'export function attachWasmExports() { Module["wasmExports"] = wasmExports; globalThis.wasmTable = wasmTable; }'
} > public/engine/pdfium.mjs
