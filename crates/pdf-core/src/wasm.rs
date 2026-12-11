//! wasm-bindgen surface used by the engine worker. Errors are thrown as `JsError` with
//! message `"{code}: {text}"`; the worker splits off the code.

use crate::{CoreError, Document};
use pdfium_render::prelude::*;
use std::sync::OnceLock;
use wasm_bindgen::prelude::*;

static PDFIUM: OnceLock<Pdfium> = OnceLock::new();

fn pdfium() -> &'static Pdfium {
    PDFIUM.get_or_init(Pdfium::default)
}

fn js(e: CoreError) -> JsError {
    JsError::new(&format!("{}: {}", e.code(), e))
}

#[wasm_bindgen]
pub struct RenderedPage {
    pub width: u32,
    pub height: u32,
    rgba: Vec<u8>,
}

#[wasm_bindgen]
impl RenderedPage {
    /// Moves the pixel buffer out (copied once into a JS Uint8Array).
    pub fn take_rgba(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.rgba)
    }
}

#[wasm_bindgen]
pub struct PdfDoc {
    doc: Document<'static>,
}

#[wasm_bindgen]
impl PdfDoc {
    pub fn open(bytes: Vec<u8>, password: Option<String>) -> Result<PdfDoc, JsError> {
        Ok(PdfDoc { doc: Document::open(pdfium(), bytes, password.as_deref()).map_err(js)? })
    }

    pub fn page_count(&self) -> u32 {
        self.doc.page_count()
    }

    /// Flat `[w0, h0, w1, h1, ...]` in displayed points.
    pub fn page_sizes(&self) -> Result<Vec<f32>, JsError> {
        let mut out = Vec::with_capacity(self.doc.page_count() as usize * 2);
        for i in 0..self.doc.page_count() {
            let (w, h) = self.doc.page_size(i).map_err(js)?;
            out.extend([w, h]);
        }
        Ok(out)
    }

    pub fn encrypted(&self) -> bool {
        self.doc.was_encrypted()
    }

    pub fn render(&self, index: u32, scale: f32) -> Result<RenderedPage, JsError> {
        let r = self.doc.render(index, scale).map_err(js)?;
        Ok(RenderedPage { width: r.width, height: r.height, rgba: r.rgba })
    }

    /// `{ hits: Hit[], truncated }` — Hit = `{ page, rects: [x, y, w, h][] }` in display points.
    pub fn search(&self, query: &str, case_sensitive: bool, limit: u32) -> Result<JsValue, JsError> {
        let r = self.doc.search_limited(query, case_sensitive, limit as usize).map_err(js)?;
        Ok(serde_wasm_bindgen::to_value(&r)?)
    }

    /// `OutlineItem[]` — `{ title, page: number | null, children }`.
    pub fn outline(&self) -> Result<JsValue, JsError> {
        Ok(serde_wasm_bindgen::to_value(&self.doc.outline())?)
    }

    pub fn page_text(&self, index: u32) -> Result<String, JsError> {
        self.doc.page_text(index).map_err(js)
    }

    /// `rects` is flat `[x, y, w, h, ...]` in display points.
    pub fn redact_rasterize(&mut self, index: u32, rects: Vec<f32>) -> Result<(), JsError> {
        let rects: Vec<[f32; 4]> = rects.chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect();
        self.doc.redact_rasterize(index, &rects).map_err(js)
    }

    pub fn save(&self) -> Result<Vec<u8>, JsError> {
        self.doc.save().map_err(js)
    }
}
