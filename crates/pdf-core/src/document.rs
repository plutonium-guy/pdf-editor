use crate::error::CoreError;
use pdfium_render::prelude::*;

/// Largest input accepted, checked before PDFium parses anything.
pub const MAX_BYTES: usize = 200 * 1024 * 1024;

/// Parses `bytes`, mapping load failures to password / corrupt errors.
pub(crate) fn load<'a>(pdfium: &'a Pdfium, bytes: Vec<u8>, password: Option<&str>) -> Result<PdfDocument<'a>, CoreError> {
    // PDFium reports load errors through a process-global FPDF_GetLastError(); hold a lock
    // so concurrent opens (native, multi-threaded) can't read each other's error.
    static LOAD: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOAD.lock().unwrap_or_else(|p| p.into_inner());
    pdfium.load_pdf_from_byte_vec(bytes, password).map_err(|e| CoreError::from_load(e, password.is_some()))
}

#[derive(Debug)]
/// An open PDF. Page indices are zero-based; sizes are in points as displayed (after /Rotate).
pub struct Document<'a> {
    pub(crate) doc: PdfDocument<'a>,
    pub(crate) annots: crate::annot::AnnotMap,
    pub(crate) fonts: crate::fonts::FontRegistry,
    pub(crate) pdfium: &'a Pdfium,
    password: Option<String>,
    /// Set when objects were removed or replaced: PDFium still writes unreferenced objects
    /// it created this session, so `save` must compact (reload + save) to drop them.
    pub(crate) garbage: bool,
}

/// RGBA8 pixels, row-major, opaque.
#[derive(Debug)]
pub struct Rendered {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl<'a> Document<'a> {
    pub fn open(pdfium: &'a Pdfium, bytes: Vec<u8>, password: Option<&str>) -> Result<Self, CoreError> {
        if bytes.len() > MAX_BYTES {
            return Err(CoreError::TooLarge);
        }
        let doc = load(pdfium, bytes, password)?;
        Ok(Document { doc, annots: Default::default(), fonts: Default::default(), pdfium, password: password.map(str::to_string), garbage: false })
    }

    pub(crate) fn password(&self) -> Option<&str> {
        self.password.as_deref()
    }

    pub(crate) fn set_password(&mut self, password: Option<String>) {
        self.password = password;
    }

    pub fn page_count(&self) -> u32 {
        self.doc.pages().len() as u32
    }

    pub fn was_encrypted(&self) -> bool {
        !matches!(
            self.doc.permissions().security_handler_revision(),
            Ok(PdfSecurityHandlerRevision::Unprotected)
        )
    }

    pub(crate) fn page(&self, index: u32) -> Result<PdfPage<'_>, CoreError> {
        if index >= self.page_count() {
            return Err(CoreError::PageOutOfRange(index));
        }
        Ok(self.doc.pages().get(index as PdfPageIndex)?)
    }

    pub fn page_size(&self, index: u32) -> Result<(f32, f32), CoreError> {
        let p = self.page(index)?;
        Ok((p.width().value, p.height().value))
    }

    /// Renders a page; scale 1.0 = 72 DPI. Annotations and form fields are drawn.
    pub fn render(&self, index: u32, scale: f32) -> Result<Rendered, CoreError> {
        self.render_with(index, scale, true)
    }

    /// Renders only the page content: no annotations, no form fields (e.g. for OCR, so their
    /// text doesn't become page text).
    pub fn render_content(&self, index: u32, scale: f32) -> Result<Rendered, CoreError> {
        self.render_with(index, scale, false)
    }

    fn render_with(&self, index: u32, scale: f32, extras: bool) -> Result<Rendered, CoreError> {
        let page = self.page(index)?;
        let w = (page.width().value * scale).round().max(1.0) as i32;
        let h = (page.height().value * scale).round().max(1.0) as i32;
        let cfg = PdfRenderConfig::new()
            .set_target_size(w, h)
            .render_form_data(extras)
            .render_annotations(extras)
            .set_clear_color(PdfColor::WHITE);
        let bmp = page.render_with_config(&cfg)?;
        Ok(Rendered { width: bmp.width() as u32, height: bmp.height() as u32, rgba: bmp.as_rgba_bytes() })
    }

    /// Serialized document. After deletions/replacements the bytes are reloaded and saved
    /// again so deleted content (e.g. a removed signature image) is not left in the file.
    pub fn save(&self) -> Result<Vec<u8>, CoreError> {
        let bytes = self.doc.save_to_bytes()?;
        if !self.garbage {
            return Ok(bytes);
        }
        let copy = self.pdfium.load_pdf_from_byte_vec(bytes, self.password.as_deref())?;
        Ok(copy.save_to_bytes()?)
    }
}
