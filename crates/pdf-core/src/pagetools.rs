//! Page tools: crop, flip, resize, N-up, split in half, remove annotations.

use crate::annot::load_page;
use crate::error::CoreError;
use crate::geom::to_page_rect;
use crate::{AnnotKind, Document};
use pdfium_render::prelude::*;

impl Document<'_> {
    /// Applies `m` to the page's content and its annotations (links, comments, form fields).
    /// Must be the last call on `page`: see `PdfPage::transform`.
    fn transform_page(&self, page: &mut PdfPage, m: [f32; 6]) -> Result<(), CoreError> {
        let [a, b, c, d, e, f] = m.map(f64::from);
        // SAFETY: the page handle is live (the page is loaded and not yet transformed).
        unsafe { self.doc.bindings().FPDFPage_TransformAnnots(page.page_handle(), a, b, c, d, e, f) };
        page.transform(m[0], m[1], m[2], m[3], m[4], m[5])?;
        Ok(())
    }

    /// Crops pages by margins `[top, right, bottom, left]` in display points.
    pub fn crop_pages(&mut self, pages: &[u32], margins: [f32; 4]) -> Result<(), CoreError> {
        let [t, r, b, l] = margins;
        if margins.iter().any(|m| !m.is_finite() || *m < 0.0) {
            return Err(CoreError::Invalid("bad margins".into()));
        }
        for &p in pages {
            let (dw, dh) = self.page_size(p)?;
            if l + r >= dw - 10.0 || t + b >= dh - 10.0 {
                return Err(CoreError::Invalid("the margins leave nothing of the page".into()));
            }
            let mut page = load_page(&self.doc, p)?;
            let rect = to_page_rect(&page, [l, t, dw - l - r, dh - t - b])?;
            page.boundaries_mut().set_crop(rect)?;
        }
        Ok(())
    }

    /// Mirrors page content left↔right (`horizontal`) or top↔bottom, as displayed.
    pub fn flip_pages(&mut self, pages: &[u32], horizontal: bool) -> Result<(), CoreError> {
        for &p in pages {
            let mut page = load_page(&self.doc, p)?;
            let quarter = matches!(page.rotation()?, PdfPageRenderRotation::Degrees90 | PdfPageRenderRotation::Degrees270);
            let across_x = horizontal != quarter; // a rotated page's display x is its page y
            let b = page.boundaries().crop().or_else(|_| page.boundaries().media())?.bounds;
            let m = if across_x {
                [-1.0, 0.0, 0.0, 1.0, b.left().value + b.right().value, 0.0]
            } else {
                [1.0, 0.0, 0.0, -1.0, 0.0, b.bottom().value + b.top().value]
            };
            self.transform_page(&mut page, m)?;
            // transform() writes the content stream itself and reloads the page.
        }
        Ok(())
    }

    /// Gives pages a new displayed size, scaling and centring their content to fit.
    pub fn resize_pages(&mut self, pages: &[u32], size: (f32, f32)) -> Result<(), CoreError> {
        if !(size.0 >= 36.0 && size.1 >= 36.0 && size.0 <= 14400.0 && size.1 <= 14400.0) {
            return Err(CoreError::Invalid("bad page size".into()));
        }
        for &p in pages {
            let mut page = load_page(&self.doc, p)?;
            let quarter = matches!(page.rotation()?, PdfPageRenderRotation::Degrees90 | PdfPageRenderRotation::Degrees270);
            let (w, h) = if quarter { (size.1, size.0) } else { size };
            let b = page.boundaries().crop().or_else(|_| page.boundaries().media())?.bounds;
            let (l, bo, w0, h0) = (b.left().value, b.bottom().value, b.width().value, b.height().value);
            let s = (w / w0).min(h / h0);
            let full = PdfRect::new_from_values(0.0, 0.0, h, w);
            page.boundaries_mut().set_media(full)?;
            page.boundaries_mut().set_crop(full)?;
            // Last: transform() reloads the page, leaving its boundaries/objects collections
            // holding a closed handle — the page mustn't be used through them afterwards.
            self.transform_page(&mut page, [s, 0.0, 0.0, s, -s * l + (w - s * w0) / 2.0, -s * bo + (h - s * h0) / 2.0])?;
        }
        Ok(())
    }

    /// A new PDF with `cols × rows` pages per sheet of `sheet` size (points).
    pub fn n_up(&self, cols: u8, rows: u8, sheet: (f32, f32)) -> Result<Vec<u8>, CoreError> {
        if cols == 0 || rows == 0 {
            return Err(CoreError::Invalid("bad layout".into()));
        }
        let size = PdfPagePaperSize::new_custom(PdfPoints::new(sheet.0), PdfPoints::new(sheet.1));
        let out = self.doc.pages().tile_into_new_document(rows, cols, size)?;
        Ok(out.save_to_bytes()?)
    }

    /// Splits each page into its left and right halves, as displayed (two-page scans).
    pub fn split_pages_in_half(&mut self, pages: &[u32]) -> Result<(), CoreError> {
        let mut sorted = pages.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        for &p in sorted.iter().rev() {
            let (dw, _) = self.page_size(p)?;
            let single = self.extract_pages(&[p])?;
            self.import_pages(single, None, p + 1)?;
            self.crop_pages(&[p], [0.0, dw / 2.0, 0.0, 0.0])?;
            self.crop_pages(&[p + 1], [0.0, 0.0, 0.0, dw / 2.0])?;
        }
        Ok(())
    }

    /// Deletes annotations of the given kinds (all when None); returns how many.
    pub fn remove_annotations(&mut self, kinds: Option<&[AnnotKind]>) -> Result<u32, CoreError> {
        let mut n = 0;
        for p in 0..self.page_count() {
            for a in self.annot_list(p)? {
                if kinds.is_none_or(|k| k.contains(&a.kind)) {
                    self.annot_delete(&a.id)?;
                    n += 1;
                }
            }
        }
        Ok(n)
    }
}
