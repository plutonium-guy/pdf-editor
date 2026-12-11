//! Invisible text layer (from OCR): words placed over a scanned page so it becomes
//! searchable and selectable while looking exactly the same.

use crate::annot::load_page;
use crate::error::CoreError;
use crate::geom::to_page_point;
use crate::Document;
use pdfium_render::prelude::*;
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct OcrWord {
    pub text: String,
    /// Display space `[x, y, w, h]` of the word's box.
    pub rect: [f32; 4],
}

/// Helvetica's ascent + descent (per 1 pt of size) and descent alone.
const HELV_HEIGHT: f32 = 0.925;
const HELV_DESCENT: f32 = 0.207;

impl Document<'_> {
    /// Appends `words` to page `index` as invisible text (render mode 3), each stretched
    /// horizontally to its box. Existing content is not rewritten.
    pub fn add_text_layer(&mut self, index: u32, words: &[OcrWord]) -> Result<(), CoreError> {
        let font = self.doc.fonts_mut().helvetica();
        let mut page = load_page(&self.doc, index)?;
        // Page-space vectors for one display point right / up.
        let o = to_page_point(&page, [0.0, 100.0])?;
        let r = to_page_point(&page, [100.0, 100.0])?;
        let u = to_page_point(&page, [0.0, 0.0])?;
        let right = ((r.0 - o.0) / 100.0, (r.1 - o.1) / 100.0);
        let up = ((u.0 - o.0) / 100.0, (u.1 - o.1) / 100.0);
        let mut added = 0;
        for w in words {
            let text = w.text.trim();
            let [x, y, bw, bh] = w.rect;
            if text.is_empty() || !(bw > 0.5 && bh > 0.5) || ![x, y, bw, bh].iter().all(|v| v.is_finite()) {
                continue;
            }
            let size = bh / HELV_HEIGHT;
            let mut t = PdfPageTextObject::new(&self.doc, text, font, PdfPoints::new(size))?;
            // Ink extent at the origin: its left edge is the first glyph's side bearing.
            let b = t.bounds()?;
            let natural = b.width().value.max(0.01);
            let sx = bw / natural;
            let bearing = b.left().value * sx;
            // Baseline start: ink starts at the box's left edge; descent above its bottom
            // (display y grows down).
            let origin = to_page_point(&page, [x - bearing, y + bh - HELV_DESCENT * size])?;
            t.set_render_mode(PdfPageTextRenderMode::Invisible)?;
            t.apply_matrix(PdfMatrix::new(right.0 * sx, right.1 * sx, up.0, up.1, origin.0, origin.1))?;
            page.objects_mut().add_text_object(t)?;
            added += 1;
        }
        if added > 0 {
            page.regenerate_content()?;
        }
        Ok(())
    }
}
