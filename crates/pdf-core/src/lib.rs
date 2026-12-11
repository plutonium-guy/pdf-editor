//! Document logic for the PDF editor, on top of pdfium-render.
//! Plain Rust (natively testable) plus a thin wasm-bindgen layer in `wasm`.

mod document;
mod error;
mod geom;
mod redact;
mod text;

pub use document::{Document, Rendered, MAX_BYTES};
pub use error::CoreError;
pub use redact::REDACT_DPI;
pub use text::{Hit, OutlineItem, SearchResult};

#[cfg(target_arch = "wasm32")]
pub mod wasm;
