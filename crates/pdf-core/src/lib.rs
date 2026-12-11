//! Document logic for the PDF editor, on top of pdfium-render.
//! Plain Rust (natively testable) plus a thin wasm-bindgen layer in `wasm`.

#[cfg(target_arch = "wasm32")]
pub mod wasm;
