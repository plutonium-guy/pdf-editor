//! Document logic for the PDF editor, on top of pdfium-render.
//! Plain Rust (natively testable) plus a thin wasm-bindgen layer in `wasm`.

mod annot;
mod content;
mod detect;
mod document;
mod error;
mod fonts;
mod forms;
mod geom;
mod links;
mod pages;
mod pagetools;
mod redact;
mod stamp;
mod subset;
mod images;
mod ocr;
mod text;
mod text_select;

pub use annot::{AnnotData, AnnotInfo, AnnotKind, ImageData, Point, Rect};
pub use content::{ImageObjInfo, ReplaceResult, TextEdit, TextObjInfo};
pub use detect::{Candidate, CandidateKind};
pub use document::{Document, Rendered, MAX_BYTES};
pub use error::CoreError;
pub use links::{LinkInfo, LinkTarget};
pub use forms::{FieldInfo, FieldKind};
pub use pages::Snapshot;
pub use redact::REDACT_DPI;
pub use images::ExtractedImage;
pub use ocr::OcrWord;
pub use stamp::{StampItem, StampPosition, StampStyle};
pub use text::{Hit, OutlineItem, SearchResult};

#[cfg(target_arch = "wasm32")]
pub mod wasm;
