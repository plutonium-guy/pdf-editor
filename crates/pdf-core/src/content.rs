//! Existing page content: text objects (list, edit in place, undo) — and, later, images.
//!
//! Edits never remove objects, so object indices stay valid for undo: an edit in the same font
//! changes the object; a font change empties the old object (its text is gone from the file)
//! and appends a replacement with the same transform.

use crate::annot::load_page;
use crate::error::CoreError;
use crate::fonts::style_key;
use crate::geom::to_display_rect;
use crate::{Document, Point, Rect};
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextObjInfo {
    pub index: u32,
    pub rect: Rect,
    pub text: String,
    /// Font name without the subset prefix ("ABCDEF+").
    pub font: String,
    /// Displayed size in points.
    pub size: f32,
    pub color: String,
    pub bold: bool,
    pub italic: bool,
    pub editable: bool,
    /// The bundled family that best matches this font (for replacement / style changes).
    pub closest: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TextEdit {
    pub text: String,
    /// Displayed size in points.
    pub size: Option<f32>,
    pub color: Option<String>,
    /// A bundled family (`font_load`ed); setting it, or bold/italic, switches the font.
    pub font_family: Option<String>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    /// Accept that other lines on the page reflow (PDFium can't keep Tc/Tw/Tz spacing).
    pub allow_reflow: bool,
}

/// Windows-1252 characters a non-embedded simple font (e.g. Helvetica) can show.
const WIN_ANSI_EXTRA: &str = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";

fn strip_subset(name: &str) -> &str {
    match name.split_once('+') {
        Some((tag, rest)) if tag.len() == 6 && tag.chars().all(|c| c.is_ascii_uppercase()) => rest,
        _ => name,
    }
}

fn hex(c: PdfColor) -> String {
    format!("#{:02x}{:02x}{:02x}", c.red(), c.green(), c.blue())
}

fn closest(font: &PdfFont) -> &'static str {
    let n = font.name().to_lowercase();
    if font.is_fixed_pitch() || n.contains("courier") || n.contains("mono") {
        "Liberation Mono"
    } else if font.is_serif() || n.contains("times") || n.contains("serif") && !n.contains("sans") || n.contains("georgia") {
        "Liberation Serif"
    } else {
        "Liberation Sans"
    }
}

fn info(page: &PdfPage, index: usize, t: &PdfPageTextObject, obj: &PdfPageObject) -> Result<TextObjInfo, CoreError> {
    let font = t.font();
    let name = strip_subset(&font.name()).to_string();
    let lname = name.to_lowercase();
    let text = t.text();
    // Invisible text (Tr 3) is an OCR layer under a scanned image: not something to edit.
    let visible = !matches!(t.render_mode(), PdfPageTextRenderMode::Invisible);
    Ok(TextObjInfo {
        index: index as u32,
        rect: to_display_rect(page, &obj.bounds()?.to_rect())?,
        editable: visible && !text.trim().is_empty(),
        size: t.unscaled_font_size().value * text_scale(t),
        color: hex(obj.fill_color()?),
        bold: matches!(
            font.weight(),
            Ok(PdfFontWeight::Weight600 | PdfFontWeight::Weight700Bold | PdfFontWeight::Weight800 | PdfFontWeight::Weight900)
        ) || matches!(font.weight(), Ok(PdfFontWeight::Custom(w)) if w >= 600)
            || font.is_bold_reenforced()
            || lname.contains("bold"),
        italic: font.is_italic() || lname.contains("italic") || lname.contains("oblique"),
        closest: closest(&font).to_string(),
        font: name,
        text,
    })
}

/// How much the object's matrix scales its font vertically (rotation-safe).
fn text_scale(t: &PdfPageTextObject) -> f32 {
    t.matrix().map(|m| m.c().hypot(m.d())).unwrap_or(1.0).max(0.001)
}

/// Characters of `wanted` that came back fewer times than written (space included).
fn lost_chars(wanted: &str, back: &str) -> String {
    let mut out = String::new();
    for c in wanted.chars() {
        if out.contains(c) {
            continue;
        }
        let n = |s: &str| s.chars().filter(|&x| x == c || (c == ' ' && x == '\u{a0}')).count();
        if n(back) < n(wanted) {
            out.push(c);
        }
    }
    out
}

fn parse_hex(s: &str) -> Result<PdfColor, CoreError> {
    let bad = || CoreError::Invalid(format!("bad color {s:?}"));
    let h = s.strip_prefix('#').filter(|h| h.len() == 6).ok_or_else(bad)?;
    let v = u32::from_str_radix(h, 16).map_err(|_| bad())?;
    Ok(PdfColor::new((v >> 16) as u8, (v >> 8) as u8, v as u8, 255))
}

fn norm(s: &str) -> String {
    s.replace('\u{a0}', " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Document<'_> {
    pub fn text_objects(&self, page: u32) -> Result<Vec<TextObjInfo>, CoreError> {
        let p = load_page(&self.doc, page)?;
        let mut out = Vec::new();
        for (i, obj) in p.objects().iter().enumerate() {
            if let Some(t) = obj.as_text_object() {
                out.push(info(&p, i, t, &obj)?);
            }
        }
        Ok(out)
    }

    /// The topmost editable text object under a display point (2 pt tolerance).
    pub fn text_object_at(&self, page: u32, at: Point) -> Result<Option<TextObjInfo>, CoreError> {
        let hit = |o: &TextObjInfo| {
            let [x, y, w, h] = o.rect;
            o.editable && at[0] >= x - 2.0 && at[0] <= x + w + 2.0 && at[1] >= y - 2.0 && at[1] <= y + h + 2.0
        };
        Ok(self.text_objects(page)?.into_iter().rev().find(hit))
    }

    /// Characters of `text` the object's own font can't show (unique, in order).
    fn missing_glyphs(&self, p: &PdfPage, font: &PdfFont, text: &str) -> String {
        let name = font.name();
        let subset = strip_subset(&name) != name;
        let mut ok: std::collections::HashSet<char> = std::collections::HashSet::new();
        if subset {
            // A subset only has the glyphs used with it: allow those seen with this font.
            for obj in p.objects().iter() {
                if let Some(t) = obj.as_text_object() {
                    if t.font().name() == name {
                        ok.extend(t.text().chars());
                    }
                }
            }
        }
        let mut missing = String::new();
        for c in text.chars() {
            if c.is_whitespace() || missing.contains(c) {
                continue;
            }
            let fine = if subset {
                ok.contains(&c)
            } else if !font.is_embedded().unwrap_or(false) {
                (c as u32) < 0x100 || WIN_ANSI_EXTRA.contains(c)
            } else {
                true
            };
            if !fine {
                missing.push(c);
            }
        }
        missing
    }

    /// Edits text object `index` on `page`. Either the edit applies cleanly — the text reads
    /// back exactly and no other line on the page moved — or the page is restored byte for byte
    /// and an error says why (`missing_glyphs` with the characters, or `layout_changed`).
    /// Undo is the caller's snapshot: PDF text can't always be re-encoded losslessly.
    pub fn text_edit(&mut self, page: u32, index: u32, e: &TextEdit) -> Result<(), CoreError> {
        let backup = self.doc.save_to_bytes()?;
        let result = self.text_edit_checked(page, index, e);
        if result.is_err() {
            self.reload_from(backup)?;
        }
        result
    }

    /// Reloads the document from `bytes` (same password). Annotation ids are unaffected:
    /// text edits never touch annotations.
    pub(crate) fn reload_from(&mut self, bytes: Vec<u8>) -> Result<(), CoreError> {
        self.doc = crate::document::load(self.pdfium, bytes, self.password())?;
        self.fonts.reset_tokens();
        Ok(())
    }

    fn text_edit_checked(&mut self, page: u32, index: u32, e: &TextEdit) -> Result<(), CoreError> {
        let objects = self.text_objects(page)?;
        let current = objects.iter().find(|o| o.index == index).cloned().ok_or_else(|| CoreError::Invalid("not a text object".into()))?;
        if !current.editable {
            return Err(CoreError::Invalid("this text can't be edited".into()));
        }
        let layout: Vec<(u32, Rect)> = objects.iter().filter(|o| o.index != index && !o.text.is_empty()).map(|o| (o.index, o.rect)).collect();
        let style_change = e.bold.is_some_and(|b| b != current.bold) || e.italic.is_some_and(|i| i != current.italic);
        let family = e.font_family.clone().or_else(|| style_change.then(|| current.closest.clone()));
        // Text already set in one of our font subsets keeps that font, grown as needed.
        let own = if family.is_none() { self.fonts.key_for(&current.font).map(str::to_string) } else { None };
        let token = match (&family, own) {
            (None, Some(key)) => Some(self.font_token(&key, &e.text).ok_or_else(|| CoreError::Invalid(format!("font {key} is not loaded")))?),
            (Some(f), _) => {
                let key = style_key(f, e.bold.unwrap_or(current.bold), e.italic.unwrap_or(current.italic));
                Some(self.font_token(&key, &e.text).ok_or_else(|| CoreError::Invalid(format!("font {key} is not loaded")))?)
            }
            (None, None) => None,
        };
        let color = e.color.as_deref().map(parse_hex).transpose()?;

        let mut p = load_page(&self.doc, page)?;
        let (unscaled, scale, fill, matrix, mode, missing) = {
            let obj = p.objects().get(index as PdfPageObjectIndex)?;
            let t = obj.as_text_object().ok_or_else(|| CoreError::Invalid("not a text object".into()))?;
            let missing = if token.is_none() { self.missing_glyphs(&p, &t.font(), &e.text) } else { String::new() };
            (t.unscaled_font_size().value, text_scale(t), t.fill_color()?, t.matrix()?, t.render_mode(), missing)
        };
        if !missing.is_empty() {
            return Err(CoreError::MissingGlyphs(missing));
        }
        let new_unscaled = e.size.map(|s| s / scale).unwrap_or(unscaled);
        let set = |p: &PdfPage, text: &str, size: f32, c: PdfColor| -> Result<(), CoreError> {
            let mut o = p.objects().get(index as PdfPageObjectIndex)?;
            let t = o.as_text_object_mut().ok_or_else(|| CoreError::Invalid("not a text object".into()))?;
            t.set_text(text)?;
            t.set_unscaled_font_size(PdfPoints::new(size))?;
            t.set_fill_color(c)?;
            Ok(())
        };
        let check_index = match token {
            None => {
                set(&p, &e.text, new_unscaled, color.unwrap_or(fill))?;
                index
            }
            Some(token) => {
                let mut n = PdfPageTextObject::new(&self.doc, &e.text, token, PdfPoints::new(new_unscaled))?;
                n.apply_matrix(matrix)?;
                n.set_fill_color(color.unwrap_or(fill))?;
                n.set_render_mode(mode)?;
                set(&p, "", unscaled, fill)?;
                p.objects_mut().add_text_object(n)?;
                (p.objects().len() - 1) as u32
            }
        };
        p.regenerate_content()?;
        drop(p);

        // 1. The text must read back as written (a font without a glyph — even a space — fails).
        let after = self.text_objects(page)?;
        let back = after.iter().find(|o| o.index == check_index).map(|o| o.text.clone()).unwrap_or_default();
        if norm(&back) != norm(&e.text) {
            let lost = lost_chars(&e.text, &back);
            return Err(CoreError::MissingGlyphs(if lost.is_empty() { " ".into() } else { lost }));
        }
        // 2. Nothing else may move: PDFium rewrites the whole content stream and drops spacing
        //    operators (Tc/Tw/Tz) and kerning some generators rely on.
        let moved = layout
            .iter()
            .filter(|(i, r)| match after.iter().find(|o| o.index == *i) {
                Some(o) => r.iter().zip(o.rect).any(|(a, b)| (a - b).abs() > 0.6),
                None => true,
            })
            .count();
        if moved > 0 && !e.allow_reflow {
            return Err(CoreError::LayoutChanged(moved as u32));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceResult {
    /// Occurrences replaced.
    pub replaced: u32,
    /// Occurrences left alone because no font could show the replacement.
    pub missing: u32,
    /// Occurrences left alone because editing them would have moved other text.
    pub skipped: u32,
}

/// `text` with every occurrence of `query` replaced, and how many there were.
fn replace_in(text: &str, query: &str, repl: &str, case_sensitive: bool) -> (String, u32) {
    let fold = |c: char| if case_sensitive { c } else { c.to_lowercase().next().unwrap_or(c) };
    let t: Vec<char> = text.chars().collect();
    let q: Vec<char> = query.chars().map(fold).collect();
    if q.is_empty() {
        return (text.to_string(), 0);
    }
    let (mut out, mut i, mut n) = (String::new(), 0, 0);
    while i < t.len() {
        if i + q.len() <= t.len() && t[i..i + q.len()].iter().map(|&c| fold(c)).eq(q.iter().copied()) {
            out.push_str(repl);
            i += q.len();
            n += 1;
        } else {
            out.push(t[i]);
            i += 1;
        }
    }
    (out, n)
}

impl Document<'_> {
    /// Replaces `query` with `replacement` inside text objects (all pages, or just `page`).
    /// Matches spanning several text objects aren't touched. When the object's font lacks a
    /// glyph, the closest bundled family is used if its font is loaded; otherwise skipped.
    pub fn replace_text(&mut self, query: &str, replacement: &str, case_sensitive: bool, page: Option<u32>) -> Result<ReplaceResult, CoreError> {
        self.replace_text_at(query, replacement, case_sensitive, page, None)
    }

    /// `replace_text` limited to the text object under display point `at` on `page`.
    pub fn replace_text_at(
        &mut self,
        query: &str,
        replacement: &str,
        case_sensitive: bool,
        page: Option<u32>,
        at: Option<Point>,
    ) -> Result<ReplaceResult, CoreError> {
        let pages: Vec<u32> = match page {
            Some(p) => vec![p],
            None => (0..self.page_count()).collect(),
        };
        let mut res = ReplaceResult { replaced: 0, missing: 0, skipped: 0 };
        for p in pages {
            for o in self.text_objects(p)? {
                if let Some([x, y]) = at {
                    let [rx, ry, rw, rh] = o.rect;
                    if x < rx - 1.0 || x > rx + rw + 1.0 || y < ry - 1.0 || y > ry + rh + 1.0 {
                        continue;
                    }
                }
                let (new, n) = replace_in(&o.text, query, replacement, case_sensitive);
                if n == 0 {
                    continue;
                }
                if !o.editable {
                    continue;
                }
                let edit = TextEdit { text: new, ..Default::default() };
                match self.text_edit(p, o.index, &edit) {
                    Ok(()) => res.replaced += n,
                    Err(CoreError::MissingGlyphs(_)) => {
                        let styled = style_key(&o.closest, o.bold, o.italic);
                        let (bold, italic) = if self.font_loaded(&styled) { (o.bold, o.italic) } else { (false, false) };
                        if !self.font_loaded(&style_key(&o.closest, bold, italic)) {
                            res.missing += n;
                            continue;
                        }
                        let e = TextEdit { font_family: Some(o.closest.clone()), bold: Some(bold), italic: Some(italic), ..edit };
                        match self.text_edit(p, o.index, &e) {
                            Ok(()) => res.replaced += n,
                            Err(CoreError::MissingGlyphs(_)) => res.missing += n,
                            Err(CoreError::LayoutChanged(_)) => res.skipped += n,
                            Err(e) => return Err(e),
                        }
                    }
                    Err(CoreError::LayoutChanged(_)) => res.skipped += n,
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(res)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageObjInfo {
    pub index: u32,
    pub rect: Rect,
}

impl Document<'_> {
    /// Image objects in the page content (not annotations), display space.
    pub fn image_objects(&self, page: u32) -> Result<Vec<ImageObjInfo>, CoreError> {
        let p = load_page(&self.doc, page)?;
        let mut out = Vec::new();
        for (i, obj) in p.objects().iter().enumerate() {
            if obj.as_image_object().is_some() {
                out.push(ImageObjInfo { index: i as u32, rect: to_display_rect(&p, &obj.bounds()?.to_rect())? });
            }
        }
        Ok(out)
    }

    pub fn image_object_at(&self, page: u32, at: Point) -> Result<Option<ImageObjInfo>, CoreError> {
        let inside = |i: &ImageObjInfo| {
            let [x, y, w, h] = i.rect;
            at[0] >= x && at[0] <= x + w && at[1] >= y && at[1] <= y + h
        };
        Ok(self.image_objects(page)?.into_iter().rev().find(inside))
    }

    /// Removes an image from the page content. (Undo is a snapshot restore: the removed
    /// object can't be put back at its index.)
    pub fn image_delete(&mut self, page: u32, index: u32) -> Result<(), CoreError> {
        let mut p = load_page(&self.doc, page)?;
        let is_image = p.objects().get(index as PdfPageObjectIndex)?.as_image_object().is_some();
        if !is_image {
            return Err(CoreError::Invalid("not an image".into()));
        }
        p.objects_mut().remove_object_at_index(index as PdfPageObjectIndex)?;
        p.regenerate_content()?;
        self.garbage = true;
        Ok(())
    }
}

