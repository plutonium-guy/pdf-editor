//! Bundled TrueType fonts loaded by the app (`font_load`), embedded into the PDF when used.
//! Keys are `"{family}|{style}"`, style one of regular / bold / italic / bolditalic.

use crate::{CoreError, Document};
use pdfium_render::prelude::*;
use std::collections::HashMap;

#[derive(Debug, Default)]
pub(crate) struct FontRegistry {
    bytes: HashMap<String, Vec<u8>>,
    /// Per loaded PdfDocument; cleared whenever the document is reloaded.
    tokens: HashMap<String, PdfFontToken>,
}

impl FontRegistry {
    pub(crate) fn reset_tokens(&mut self) {
        self.tokens.clear();
    }
}

pub(crate) fn style_key(family: &str, bold: bool, italic: bool) -> String {
    let style = match (bold, italic) {
        (false, false) => "regular",
        (true, false) => "bold",
        (false, true) => "italic",
        (true, true) => "bolditalic",
    };
    format!("{family}|{style}")
}

impl Document<'_> {
    /// Registers a TrueType font under `key` (`"Family|style"`).
    pub fn font_load(&mut self, key: &str, ttf: Vec<u8>) -> Result<(), CoreError> {
        if !key.contains('|') || ttf.len() < 12 {
            return Err(CoreError::Invalid("bad font".into()));
        }
        self.fonts.tokens.remove(key);
        self.fonts.bytes.insert(key.to_string(), ttf);
        // Validate now so a broken file fails here, not at first use.
        self.font_token(key).map(|_| ()).ok_or_else(|| CoreError::Invalid("font could not be loaded".into()))
    }

    pub fn font_loaded(&self, key: &str) -> bool {
        self.fonts.bytes.contains_key(key)
    }

    /// The font for `key` in the current PdfDocument, embedding it on first use.
    pub(crate) fn font_token(&mut self, key: &str) -> Option<PdfFontToken> {
        if let Some(t) = self.fonts.tokens.get(key) {
            return Some(*t);
        }
        let bytes = self.fonts.bytes.get(key)?;
        let t = self.doc.fonts_mut().load_true_type_from_bytes(bytes, true).ok()?;
        self.fonts.tokens.insert(key.to_string(), t);
        Some(t)
    }
}
