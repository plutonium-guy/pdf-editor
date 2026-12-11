//! Text selection: the characters between two display points, as one rect per text line.

use crate::geom::{to_display_rect, to_page_point};
use crate::{CoreError, Document, Point, Rect};
use pdfium_render::prelude::*;

/// A point farther than this from every character selects nothing.
const SNAP: f32 = 20.0;

/// Character box in page space: (left, bottom, right, top).
type Bx = (f32, f32, f32, f32);

fn dist(b: Bx, p: (f32, f32)) -> f32 {
    let dx = (b.0 - p.0).max(0.0).max(p.0 - b.2);
    let dy = (b.1 - p.1).max(0.0).max(p.1 - b.3);
    (dx * dx + dy * dy).sqrt()
}

impl Document<'_> {
    /// Characters from the one nearest `from` to the one nearest `to` (either order), merged
    /// into one rect per line. Empty if the page has no text or both points are far from it.
    pub fn text_rects_between(&self, page: u32, from: Point, to: Point) -> Result<Vec<Rect>, CoreError> {
        let p = self.page(page)?;
        let text = p.text()?;
        let mut chars: Vec<Bx> = Vec::new();
        for c in text.chars().iter() {
            let b = c.loose_bounds()?;
            let bx = (b.left().value, b.bottom().value, b.right().value, b.top().value);
            chars.push(bx);
        }
        let usable = |b: &Bx| b.2 - b.0 > 0.01 && b.3 - b.1 > 0.01;
        if !chars.iter().any(usable) {
            return Ok(vec![]);
        }
        let nearest = |pt: Point| -> Result<(usize, f32), CoreError> {
            let q = to_page_point(&p, pt)?;
            Ok(chars
                .iter()
                .enumerate()
                .filter(|(_, b)| usable(b))
                .map(|(i, &b)| (i, dist(b, q)))
                .fold((0, f32::MAX), |best, x| if x.1 < best.1 { x } else { best }))
        };
        let (a, da) = nearest(from)?;
        let (b, db) = nearest(to)?;
        if da > SNAP && db > SNAP {
            return Ok(vec![]);
        }
        let (lo, hi) = (a.min(b), a.max(b));

        // Group consecutive characters into lines by their vertical centre (page space, so
        // rotated pages group along the text direction).
        let mut lines: Vec<Bx> = Vec::new();
        for &c in chars[lo..=hi].iter().filter(|b| usable(b)) {
            let centre = (c.1 + c.3) / 2.0;
            match lines.last_mut() {
                Some(l) if (centre - (l.1 + l.3) / 2.0).abs() <= (c.3 - c.1) / 2.0 => {
                    *l = (l.0.min(c.0), l.1.min(c.1), l.2.max(c.2), l.3.max(c.3));
                }
                _ => lines.push(c),
            }
        }
        lines
            .into_iter()
            .map(|l| Ok(to_display_rect(&p, &PdfRect::new_from_values(l.1, l.0, l.3, l.2))?))
            .collect()
    }
}
