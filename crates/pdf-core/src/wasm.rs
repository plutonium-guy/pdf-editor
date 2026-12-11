//! wasm-bindgen surface used by the engine worker.

use pdfium_render::prelude::*;
use std::sync::OnceLock;
use wasm_bindgen::prelude::*;

static PDFIUM: OnceLock<Pdfium> = OnceLock::new();

fn pdfium() -> &'static Pdfium {
    PDFIUM.get_or_init(Pdfium::default)
}

#[wasm_bindgen]
pub struct PdfDoc {
    doc: PdfDocument<'static>,
}

#[wasm_bindgen]
impl PdfDoc {
    pub fn open(bytes: Vec<u8>, password: Option<String>) -> Result<PdfDoc, JsError> {
        let doc = pdfium()
            .load_pdf_from_byte_vec(bytes, password.as_deref())
            .map_err(|e| JsError::new(&e.to_string()))?;
        Ok(PdfDoc { doc })
    }

    pub fn page_count(&self) -> u32 {
        self.doc.pages().len() as u32
    }
}
