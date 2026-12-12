//! Bundled TrueType fonts loaded by the app (`font_load`), embedded into the PDF when used.
//! Keys are `"{family}|{style}"`, style one of regular / bold / italic / bolditalic.

use crate::{CoreError, Document};
use pdfium_render::prelude::*;
use std::collections::{BTreeSet, HashMap};

#[derive(Debug, Default)]
pub(crate) struct FontRegistry {
    bytes: HashMap<String, Vec<u8>>,
    /// Per loaded PdfDocument, with the characters that embedded subset covers; cleared
    /// whenever the document is reloaded.
    tokens: HashMap<String, (PdfFontToken, BTreeSet<char>)>,
    /// Every character drawn with each font so far (survives reloads), so a new subset
    /// covers the old text too and later edits rarely need another embed.
    seen: HashMap<String, BTreeSet<char>>,
    /// PostScript name → key, to recognise text already set in one of our subsets.
    ps_names: HashMap<String, String>,
}

impl FontRegistry {
    /// The key of the loaded bundled font named `ps_name` (subset tag stripped), if any.
    pub(crate) fn key_for(&self, ps_name: &str) -> Option<&str> {
        self.ps_names.get(ps_name).map(String::as_str)
    }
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
        // Validate now so a broken file fails here, not at first use. Nothing is embedded
        // until text is drawn with the font.
        let face = ttf_parser::Face::parse(&ttf, 0).map_err(|_| CoreError::Invalid("font could not be loaded".into()))?;
        let ps = face
            .names()
            .into_iter()
            .find(|n| n.name_id == ttf_parser::name_id::POST_SCRIPT_NAME && n.is_unicode())
            .and_then(|n| n.to_string());
        if let Some(ps) = ps {
            self.fonts.ps_names.insert(ps, key.to_string());
        }
        self.fonts.tokens.remove(key);
        self.fonts.bytes.insert(key.to_string(), ttf);
        Ok(())
    }

    pub fn font_loaded(&self, key: &str) -> bool {
        self.fonts.bytes.contains_key(key)
    }

    /// The font for `key` in the current PdfDocument, able to draw `text`. Embeds a subset
    /// (Western base set + every character drawn with it so far) on first use, and a grown
    /// one when `text` needs characters the current subset lacks.
    pub(crate) fn font_token(&mut self, key: &str, text: &str) -> Option<PdfFontToken> {
        let full = self.fonts.bytes.get(key)?;
        let face = ttf_parser::Face::parse(full, 0).ok()?;
        let needed: BTreeSet<char> = text.chars().filter(|&c| face.glyph_index(c).is_some()).collect();
        if let Some((t, covered)) = self.fonts.tokens.get(key) {
            if needed.is_subset(covered) {
                return Some(*t);
            }
        }
        let seen = self.fonts.seen.entry(key.to_string()).or_default();
        seen.extend(needed);
        let covered: BTreeSet<char> = crate::subset::base_chars().chain(seen.iter().copied()).collect();
        let fonts = self.doc.fonts_mut();
        let t = crate::subset::subset_ttf(full, &covered)
            .and_then(|sub| fonts.load_true_type_from_bytes(&sub, true).ok())
            .or_else(|| fonts.load_true_type_from_bytes(full, true).ok())?;
        self.fonts.tokens.insert(key.to_string(), (t, covered));
        Some(t)
    }
}
