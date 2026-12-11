//! "Detect fields": proposes form fields on a print-and-fill page — runs of underscores and
//! empty boxes become text fields, small squares become checkboxes. Areas already covered by a
//! form field are skipped.

use crate::annot::load_page;
use crate::error::CoreError;
use crate::geom::to_display_rect;
use crate::{Document, Rect};
use pdfium_render::prelude::*;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CandidateKind {
    Text,
    Checkbox,
}

#[derive(Debug, Clone, Serialize)]
pub struct Candidate {
    pub kind: CandidateKind,
    /// Display space.
    pub rect: Rect,
}

fn overlaps(a: &Rect, b: &Rect) -> bool {
    a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
}

fn union(a: PdfRect, b: PdfRect) -> PdfRect {
    PdfRect::new_from_values(a.bottom().value.min(b.bottom().value), a.left().value.min(b.left().value), a.top().value.max(b.top().value), a.right().value.max(b.right().value))
}

impl Document<'_> {
    pub fn detect_fields(&self, page: u32) -> Result<Vec<Candidate>, CoreError> {
        let p = load_page(&self.doc, page)?;
        let (pw, ph) = (p.width().value, p.height().value);
        // Existing fields (and their surroundings) aren't proposed again.
        let mut taken: Vec<Rect> = Vec::new();
        for a in p.annotations().iter() {
            if a.as_form_field().is_some() {
                let r = to_display_rect(&p, &a.bounds()?)?;
                taken.push([r[0] - 4.0, r[1] - 4.0, r[2] + 8.0, r[3] + 8.0]);
            }
        }
        let mut out: Vec<Candidate> = Vec::new();
        let mut push = |kind, r: Rect, out: &mut Vec<Candidate>| {
            if !taken.iter().any(|t| overlaps(t, &r)) && !out.iter().any(|c| overlaps(&c.rect, &r)) {
                out.push(Candidate { kind, rect: r });
            }
        };

        // 1. Runs of 3+ underscores on one line → a text field sitting on that line.
        let text = p.text()?;
        let mut run: Option<(PdfRect, usize)> = None;
        let mut flush = |run: &mut Option<(PdfRect, usize)>, out: &mut Vec<Candidate>| -> Result<(), CoreError> {
            if let Some((r, n)) = run.take() {
                if n >= 3 {
                    let d = to_display_rect(&p, &r)?;
                    let h = 16.0_f32;
                    push(CandidateKind::Text, [d[0], d[1] + d[3] - h, d[2], h], out);
                }
            }
            Ok(())
        };
        for c in text.chars().iter() {
            let underscore = c.unicode_char() == Some('_');
            let b = if underscore { c.loose_bounds().ok() } else { None };
            match (underscore, b, run.as_mut()) {
                (true, Some(b), Some((r, n))) if (b.bottom().value - r.bottom().value).abs() < 2.0 && b.left().value - r.right().value < 4.0 => {
                    *r = union(*r, b);
                    *n += 1;
                }
                (true, Some(b), _) => {
                    flush(&mut run, &mut out)?;
                    run = Some((b, 1));
                }
                _ => flush(&mut run, &mut out)?,
            }
        }
        flush(&mut run, &mut out)?;

        // 2. Empty stroked boxes: squares → checkboxes, wider boxes with room for text → text.
        let texts: Vec<Rect> = p
            .objects()
            .iter()
            .filter(|o| o.as_text_object().is_some_and(|t| !t.text().trim().is_empty()))
            .filter_map(|o| o.bounds().ok().and_then(|b| to_display_rect(&p, &b.to_rect()).ok()))
            .collect();
        for o in p.objects().iter() {
            let Some(path) = o.as_path_object() else { continue };
            if !path.is_stroked().unwrap_or(false) || !matches!(path.fill_mode(), Ok(PdfPathFillMode::None)) {
                continue;
            }
            let Ok(b) = o.bounds() else { continue };
            let r = to_display_rect(&p, &b.to_rect())?;
            let (w, h) = (r[2], r[3]);
            if w > pw * 0.9 || h > ph * 0.5 {
                continue; // page frames, tables
            }
            let empty = !texts.iter().any(|t| {
                let (cx, cy) = (t[0] + t[2] / 2.0, t[1] + t[3] / 2.0);
                cx > r[0] && cx < r[0] + w && cy > r[1] && cy < r[1] + h
            });
            if !empty {
                continue;
            }
            if (7.0..=20.0).contains(&w) && (w - h).abs() < 2.5 {
                push(CandidateKind::Checkbox, r, &mut out);
            } else if w >= 30.0 && (12.0..=120.0).contains(&h) {
                push(CandidateKind::Text, [r[0] + 1.0, r[1] + 1.0, w - 2.0, h - 2.0], &mut out);
            }
        }
        Ok(out)
    }
}
