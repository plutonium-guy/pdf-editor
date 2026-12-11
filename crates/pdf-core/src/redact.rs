//! Rasterize redaction: the page is replaced by a single image with the marked areas burned
//! in black, so no original text, vector or image content survives on that page.

use crate::{geom::to_page_rect, CoreError, Document};
use pdfium_render::prelude::*;

pub const REDACT_DPI: f32 = 200.0;

impl Document<'_> {
    /// `rects` are `[x, y, w, h]` in display space (same as `Hit.rects`). Page size is kept.
    pub fn redact_rasterize(&mut self, index: u32, rects: &[[f32; 4]]) -> Result<(), CoreError> {
        if rects.is_empty() {
            return Err(CoreError::Invalid("no redaction areas".into()));
        }
        self.rasterize_page(index, rects, REDACT_DPI, false)
    }

    /// Replaces page `index` by one image of itself (annotations and fields burned in), with
    /// `rects` painted black first; `gray` renders it in greyscale.
    pub(crate) fn rasterize_page(&mut self, index: u32, rects: &[[f32; 4]], dpi: f32, gray: bool) -> Result<(), CoreError> {
        self.page(index)?; // range check
        self.garbage = true;
        // The page's annotations are burned into the image: their ids are gone.
        self.annots.invalidate_page(index);

        // 1. Flatten annotations and form widgets into page content (PDFium built-in), then
        //    reload the page so the flattened content is visible to later steps.
        {
            let mut page = self.page(index)?;
            page.flatten()?;
        }

        // 2. Paint the redaction areas as black filled paths on top of everything.
        let mut page = self.page(index)?;
        for &r in rects {
            let pr = to_page_rect(&page, r)?;
            page.objects_mut().create_path_object_rect(pr, None, None, Some(PdfColor::BLACK))?;
        }
        if !rects.is_empty() {
            page.regenerate_content()?;
        }

        // 3. Render unrotated (page space orientation) at REDACT_DPI.
        let rotation = page.rotation()?;
        page.set_rotation(PdfPageRenderRotation::None);
        let scale = dpi / 72.0;
        let (pw, ph) = (page.width().value, page.height().value);
        let cfg = PdfRenderConfig::new()
            .set_target_size((pw * scale).round() as i32, (ph * scale).round() as i32)
            .render_annotations(false)
            .render_form_data(false)
            .use_grayscale_rendering(gray)
            .set_clear_color(PdfColor::WHITE);
        let mut image = {
            let bitmap = page.render_with_config(&cfg)?;
            PdfPageImageObject::new(&self.doc, &bitmap.as_image()?)?
        };

        // 4. Remove every page object and any remaining annotation.
        while !page.objects().is_empty() {
            page.objects_mut().remove_object_at_index(0)?;
        }
        {
            let annotations = page.annotations_mut();
            while annotations.len() > 0 {
                let a = annotations.get(0)?;
                annotations.delete_annotation(a)?;
            }
        }

        // 5. Place the bitmap over the whole visible page box.
        let bounds = page.boundaries().crop().or_else(|_| page.boundaries().media())?.bounds;
        image.scale(pw, ph)?;
        image.translate(bounds.left(), bounds.bottom())?;
        page.objects_mut().add_image_object(image)?;
        page.set_rotation(rotation);
        page.regenerate_content()?;
        Ok(())
    }
}
