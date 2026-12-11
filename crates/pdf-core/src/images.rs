//! Page images (extraction) and converting pages to greyscale.

use crate::annot::load_page;
use crate::error::CoreError;
use crate::Document;
use image::{DynamicImage, RgbaImage};
use pdfium_render::prelude::*;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExtractedImage {
    /// The image's original JPEG file (its stream is DCT-encoded only).
    Jpeg { bytes: Vec<u8> },
    /// Decoded pixels, for encoding as PNG by the caller.
    Rgba { width: u32, height: u32, rgba: Vec<u8> },
}

fn luma(c: PdfColor) -> PdfColor {
    let y = (0.299 * c.red() as f32 + 0.587 * c.green() as f32 + 0.114 * c.blue() as f32).round() as u8;
    PdfColor::new(y, y, y, c.alpha())
}

fn gray_image(img: &DynamicImage) -> DynamicImage {
    let mut rgba: RgbaImage = img.to_rgba8();
    for p in rgba.pixels_mut() {
        let y = (0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32).round() as u8;
        p[0] = y;
        p[1] = y;
        p[2] = y;
    }
    DynamicImage::ImageRgba8(rgba)
}

pub const GRAY_DPI: f32 = 150.0;

impl Document<'_> {
    /// The images drawn directly in page `index`'s content, in content order.
    pub fn page_images(&self, index: u32) -> Result<Vec<ExtractedImage>, CoreError> {
        let page = load_page(&self.doc, index)?;
        let mut out = Vec::new();
        for obj in page.objects().iter() {
            let Some(img) = obj.as_image_object() else { continue };
            let filters = img.filters();
            let dct_only = filters.len() == 1 && filters.iter().all(|f| f.name() == "DCTDecode");
            if dct_only {
                if let Ok(bytes) = img.get_raw_image_data() {
                    if bytes.starts_with(&[0xFF, 0xD8]) {
                        out.push(ExtractedImage::Jpeg { bytes });
                        continue;
                    }
                }
            }
            let Ok(raw) = img.get_raw_image() else { continue }; // unsupported encodings are skipped
            let rgba = raw.to_rgba8();
            out.push(ExtractedImage::Rgba { width: rgba.width(), height: rgba.height(), rgba: rgba.into_raw() });
        }
        Ok(out)
    }

    /// Converts pages to greyscale. Vector mode recolours text, paths and images in the page
    /// content (annotations keep their colours); `rasterize` replaces each page by a greyscale
    /// image of everything, annotations included.
    ///
    /// Recolouring makes PDFium rewrite a page's content, which can drop text spacing
    /// operators (Tc/Tw/Tz) and move text. Pages where any text would move are left unchanged
    /// and returned, so the caller can offer image mode for them.
    pub fn grayscale(&mut self, pages: &[u32], rasterize: bool) -> Result<Vec<u32>, CoreError> {
        if rasterize {
            for &p in pages {
                self.rasterize_page(p, &[], GRAY_DPI, true)?;
            }
            return Ok(Vec::new());
        }
        let backup = self.doc.save_to_bytes()?;
        let mut skipped = Vec::new();
        for &p in pages {
            if !self.recolour_page_checked(p)? {
                skipped.push(p);
            }
        }
        if !skipped.is_empty() {
            // Undo everything and redo only the pages that stay put.
            self.reload_from(backup)?;
            for &p in pages.iter().filter(|p| !skipped.contains(p)) {
                self.recolour_page(p)?;
            }
        }
        Ok(skipped)
    }

    /// Recolours page `p`; false when doing so moved any text.
    fn recolour_page_checked(&mut self, p: u32) -> Result<bool, CoreError> {
        let layout: Vec<_> = self.text_objects(p)?.into_iter().map(|o| (o.index, o.rect)).collect();
        self.recolour_page(p)?;
        let after = self.text_objects(p)?;
        Ok(layout.iter().all(|(i, r)| after.iter().find(|o| o.index == *i).is_some_and(|o| r.iter().zip(o.rect).all(|(a, b)| (a - b).abs() <= 0.6))))
    }

    fn recolour_page(&mut self, p: u32) -> Result<(), CoreError> {
        let mut page = load_page(&self.doc, p)?;
        let n = page.objects().len();
        for i in 0..n {
            let mut obj = page.objects().get(i)?;
            if let Some(img) = obj.as_image_object_mut() {
                if let Ok(raw) = img.get_raw_image() {
                    img.set_image(&gray_image(&raw))?;
                }
                continue;
            }
            if obj.as_text_object().is_some() || obj.as_path_object().is_some() {
                if let Ok(c) = obj.fill_color() {
                    obj.set_fill_color(luma(c))?;
                }
                if let Ok(c) = obj.stroke_color() {
                    obj.set_stroke_color(luma(c))?;
                }
            }
        }
        page.regenerate_content()?;
        Ok(())
    }
}
