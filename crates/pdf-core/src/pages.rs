//! Page structure: delete, rotate, insert, reorder, import, extract. The annotation id map
//! follows every change so ids stay valid.

use crate::document::{load, MAX_BYTES};
use crate::error::CoreError;
use crate::Document;
use pdfium_render::prelude::*;
use std::os::raw::{c_int, c_ulong};

/// A document state to return to (undo of a page operation): saved bytes plus the
/// annotation id map, so ids stay valid across the restore.
#[derive(Debug)]
pub struct Snapshot {
    pub bytes: Vec<u8>,
    annots: crate::annot::AnnotMap,
    garbage: bool,
    /// The password these bytes open with (protect / unlock change it).
    password: Option<String>,
}

fn invalid(msg: &str) -> CoreError {
    CoreError::Invalid(msg.into())
}

fn rotation_of(turns: u32) -> PdfPageRenderRotation {
    match turns % 4 {
        0 => PdfPageRenderRotation::None,
        1 => PdfPageRenderRotation::Degrees90,
        2 => PdfPageRenderRotation::Degrees180,
        _ => PdfPageRenderRotation::Degrees270,
    }
}

fn turns_of(r: PdfPageRenderRotation) -> u32 {
    match r {
        PdfPageRenderRotation::None => 0,
        PdfPageRenderRotation::Degrees90 => 1,
        PdfPageRenderRotation::Degrees180 => 2,
        PdfPageRenderRotation::Degrees270 => 3,
    }
}

impl Document<'_> {
    pub fn snapshot(&self) -> Result<Snapshot, CoreError> {
        Ok(Snapshot { bytes: self.doc.save_to_bytes()?, annots: self.annots.clone(), garbage: self.garbage, password: self.password().map(str::to_string) })
    }

    /// Reloads `s.bytes` (with this document's password) and puts its id map back.
    pub fn restore(&mut self, s: &Snapshot) -> Result<(), CoreError> {
        self.restore_bytes(s.bytes.clone(), s)
    }

    /// `restore` with the snapshot's bytes handed over (no copy).
    pub fn restore_bytes(&mut self, bytes: Vec<u8>, s: &Snapshot) -> Result<(), CoreError> {
        let doc = load(self.pdfium, bytes, s.password.as_deref())?;
        self.set_password(s.password.clone());
        self.doc = doc;
        self.fonts.reset_tokens();
        self.annots.restore_from(&s.annots);
        self.garbage = s.garbage;
        Ok(())
    }

    /// Displayed sizes without loading each page (PDFium reads them from the page tree).
    /// The document's current bytes, as is (deleted annotations still hidden, not purged):
    /// input for an external object editor (`replace_bytes`).
    pub fn export_bytes(&self) -> Result<Vec<u8>, CoreError> {
        Ok(self.doc.save_to_bytes()?)
    }

    /// Replaces the document with an edited copy of itself (same password). Annotation ids stay
    /// valid as long as the editor kept each page's annotation order (appending is fine).
    pub fn replace_bytes(&mut self, bytes: Vec<u8>) -> Result<(), CoreError> {
        self.replace_bytes_reset(bytes, &[])
    }

    /// `replace_bytes`, also forgetting the ids on `reset` pages (their annotations were
    /// reordered, so index-based ids would point at the wrong ones).
    pub fn replace_bytes_reset(&mut self, bytes: Vec<u8>, reset: &[u32]) -> Result<(), CoreError> {
        if bytes.len() > MAX_BYTES {
            return Err(CoreError::TooLarge);
        }
        let doc = load(self.pdfium, bytes, self.password())?;
        let cached: Vec<u32> = self.annots.cached_pages();
        let old: std::collections::HashMap<u32, Vec<String>> =
            cached.iter().filter_map(|&p| crate::annot::annot_sigs(&self.doc, p).map(|s| (p, s))).collect();
        self.doc = doc;
        self.fonts.reset_tokens();
        let _ = reset; // reorders are followed by signature, so nothing needs forgetting
        let n = self.doc.pages().len() as u32;
        let doc = &self.doc;
        self.annots.realign(|p| {
            if p >= n {
                return None;
            }
            Some((old.get(&p)?.clone(), crate::annot::annot_sigs(doc, p)?))
        });
        self.garbage = true;
        Ok(())
    }

    /// Replaces the document with `bytes` that open with `password` (protect / unlock / repair).
    /// Annotation ids follow their annotations as in `replace_bytes`.
    pub fn replace_bytes_with_password(&mut self, bytes: Vec<u8>, password: Option<String>) -> Result<(), CoreError> {
        let old = self.password().map(str::to_string);
        self.set_password(password);
        let r = self.replace_bytes(bytes);
        if r.is_err() {
            self.set_password(old);
        }
        r
    }

    /// A display-space rect as PDF user space `[x, y, w, h]` (origin bottom-left).
    pub fn display_to_pdf(&self, page: u32, rect: crate::Rect) -> Result<crate::Rect, CoreError> {
        let p = self.page(page)?;
        let r = crate::geom::to_page_rect(&p, rect)?;
        Ok([r.left().value, r.bottom().value, r.width().value, r.height().value])
    }

    pub fn page_sizes(&self) -> Result<Vec<(f32, f32)>, CoreError> {
        let pages = self.doc.pages();
        (0..pages.len())
            .map(|i| {
                let r = pages.page_size(i)?;
                Ok((r.width().value, r.height().value))
            })
            .collect()
    }

    fn check_pages(&self, pages: &[u32]) -> Result<Vec<u32>, CoreError> {
        let n = self.page_count();
        if let Some(&bad) = pages.iter().find(|&&p| p >= n) {
            return Err(CoreError::PageOutOfRange(bad));
        }
        let mut v = pages.to_vec();
        v.sort_unstable();
        v.dedup();
        Ok(v)
    }

    /// Deletes the given pages (any order, duplicates ignored). At least one page must remain.
    pub fn delete_pages(&mut self, pages: &[u32]) -> Result<(), CoreError> {
        let doomed = self.check_pages(pages)?;
        if doomed.len() as u32 >= self.page_count() {
            return Err(invalid("A PDF needs at least one page"));
        }
        for &p in doomed.iter().rev() {
            self.page(p)?.delete()?;
        }
        self.annots.remap_pages(|p| {
            if doomed.binary_search(&p).is_ok() {
                None
            } else {
                Some(p - doomed.iter().filter(|&&d| d < p).count() as u32)
            }
        });
        self.garbage = true;
        Ok(())
    }

    /// Rotates pages by `quarter_turns` × 90° clockwise (negative = counter-clockwise).
    pub fn rotate_pages(&mut self, pages: &[u32], quarter_turns: i32) -> Result<(), CoreError> {
        let pages = self.check_pages(pages)?;
        let turns = quarter_turns.rem_euclid(4) as u32;
        if turns == 0 {
            return Ok(());
        }
        for &p in &pages {
            let size = self.page_size(p)?;
            let mut page = self.page(p)?;
            let now = turns_of(page.rotation()?);
            page.set_rotation(rotation_of(now + turns));
            drop(page);
            self.annots.rotate_page(p, turns, size);
        }
        Ok(())
    }

    /// Inserts a blank page of `size` (points) so it becomes page `at` (`at` = count appends).
    pub fn insert_blank(&mut self, at: u32, size: (f32, f32)) -> Result<(), CoreError> {
        if at > self.page_count() {
            return Err(CoreError::PageOutOfRange(at));
        }
        if !(size.0 >= 1.0 && size.1 >= 1.0 && size.0 <= 14400.0 && size.1 <= 14400.0) {
            return Err(invalid("bad page size"));
        }
        let paper = PdfPagePaperSize::new_custom(PdfPoints::new(size.0), PdfPoints::new(size.1));
        self.doc.pages_mut().create_page_at_index(paper, at as PdfPageIndex)?;
        self.annots.remap_pages(|p| Some(if p >= at { p + 1 } else { p }));
        Ok(())
    }

    /// Reorders pages: `order` lists every old page index once, in the new order.
    pub fn move_pages(&mut self, order: &[u32]) -> Result<(), CoreError> {
        let n = self.page_count() as usize;
        let mut seen = vec![false; n];
        let ok = order.len() == n && order.iter().all(|&p| (p as usize) < n && !std::mem::replace(&mut seen[p as usize], true));
        if !ok {
            return Err(invalid("order must list every page exactly once"));
        }
        let idx: Vec<c_int> = order.iter().map(|&p| p as c_int).collect();
        let moved = unsafe {
            let b = self.doc.bindings();
            b.is_true(b.FPDF_MovePages(self.doc.handle(), idx.as_ptr(), idx.len() as c_ulong, 0))
        };
        if !moved {
            return Err(CoreError::Pdfium("could not move pages".into()));
        }
        let mut new_of = vec![0u32; n];
        for (new, &old) in order.iter().enumerate() {
            new_of[old as usize] = new as u32;
        }
        self.annots.remap_pages(|p| new_of.get(p as usize).copied());
        Ok(())
    }

    /// Inserts all pages of another PDF at `at`; returns how many were added.
    pub fn import_pages(&mut self, bytes: Vec<u8>, password: Option<&str>, at: u32) -> Result<u32, CoreError> {
        if at > self.page_count() {
            return Err(CoreError::PageOutOfRange(at));
        }
        // One serialization measures the result; no compaction pass needed for the estimate.
        if bytes.len() > MAX_BYTES || self.doc.save_to_bytes()?.len() + bytes.len() > MAX_BYTES {
            return Err(CoreError::TooLarge);
        }
        let src = load(self.pdfium, bytes, password)?;
        let added = src.pages().len() as u32;
        if added == 0 {
            return Ok(0);
        }
        self.doc.pages_mut().copy_page_range_from_document(&src, 0..=(added - 1) as PdfPageIndex, at as PdfPageIndex)?;
        // Imported pages can still point into `src` (form widgets do: PDFium links them to the
        // source's AcroForm objects), so serialize and reload while `src` is alive. Page and
        // annotation order are unchanged, so the id map stays valid.
        let merged = self.doc.save_to_bytes()?;
        self.doc = load(self.pdfium, merged, self.password())?;
        self.fonts.reset_tokens();
        drop(src);
        self.annots.remap_pages(|p| Some(if p >= at { p + added } else { p }));
        Ok(added)
    }

    /// A new PDF with the given pages, in the given order. This document is unchanged.
    pub fn extract_pages(&self, pages: &[u32]) -> Result<Vec<u8>, CoreError> {
        if pages.is_empty() {
            return Err(invalid("no pages selected"));
        }
        self.check_pages(pages)?;
        let mut out = self.pdfium.create_new_pdf()?;
        for (i, &p) in pages.iter().enumerate() {
            out.pages_mut().copy_page_from_document(&self.doc, p as PdfPageIndex, i as PdfPageIndex)?;
        }
        Ok(out.save_to_bytes()?)
    }
}
