//! Text stamped onto pages as content: watermarks, headers/footers, page numbers, Bates.
//! Objects are only appended (existing content isn't rewritten), placed in display space so
//! they read upright on rotated pages.

use crate::annot::load_page;
use crate::error::CoreError;
use crate::fonts::style_key;
use crate::geom::to_page_point;
use crate::Document;
use pdfium_render::prelude::*;
use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum StampPosition {
    Center,
    TopLeft,
    TopCenter,
    TopRight,
    BottomLeft,
    BottomCenter,
    BottomRight,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StampStyle {
    pub position: StampPosition,
    pub size: f32,
    pub color: String,
    /// 0–1.
    pub opacity: f32,
    /// Degrees, counter-clockwise as displayed.
    pub rotation: f32,
    /// Distance from the page edges (points) for edge positions.
    pub margin: f32,
    pub font_family: Option<String>,
    pub bold: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StampItem {
    pub page: u32,
    pub text: String,
}

fn color(s: &str, opacity: f32) -> Result<PdfColor, CoreError> {
    let bad = || CoreError::Invalid(format!("bad color {s:?}"));
    let h = s.strip_prefix('#').filter(|h| h.len() == 6).ok_or_else(bad)?;
    let v = u32::from_str_radix(h, 16).map_err(|_| bad())?;
    Ok(PdfColor::new((v >> 16) as u8, (v >> 8) as u8, v as u8, (opacity.clamp(0.0, 1.0) * 255.0).round() as u8))
}

impl Document<'_> {
    pub fn stamp_text(&mut self, items: &[StampItem], s: &StampStyle) -> Result<(), CoreError> {
        if !(s.size.is_finite() && s.size > 0.0 && s.size < 1000.0) {
            return Err(CoreError::Invalid("bad size".into()));
        }
        let fill = color(&s.color, s.opacity)?;
        let font = match &s.font_family {
            Some(f) => {
                let all: String = items.iter().map(|i| i.text.as_str()).collect();
                self.font_token(&style_key(f, s.bold, false), &all)
            }
            None => None,
        };
        let font = font.unwrap_or_else(|| if s.bold { self.doc.fonts_mut().helvetica_bold() } else { self.doc.fonts_mut().helvetica() });
        for item in items {
            if item.text.is_empty() {
                continue;
            }
            let (dw, dh) = self.page_size(item.page)?;
            let mut page = load_page(&self.doc, item.page)?;
            let mut t = PdfPageTextObject::new(&self.doc, &item.text, font, PdfPoints::new(s.size))?;
            let w = t.bounds()?.width().value;
            // Page-space vectors for one display point right / up.
            let o = to_page_point(&page, [0.0, 100.0])?;
            let r = to_page_point(&page, [100.0, 100.0])?;
            let u = to_page_point(&page, [0.0, 0.0])?;
            let right = ((r.0 - o.0) / 100.0, (r.1 - o.1) / 100.0);
            let up = ((u.0 - o.0) / 100.0, (u.1 - o.1) / 100.0);
            let (sin, cos) = s.rotation.to_radians().sin_cos();
            let r2 = (cos * right.0 + sin * up.0, cos * right.1 + sin * up.1);
            let u2 = (-sin * right.0 + cos * up.0, -sin * right.1 + cos * up.1);
            let (m, size) = (s.margin, s.size);
            // Baseline start of the text, as displayed.
            let origin = match s.position {
                StampPosition::Center => {
                    let c = to_page_point(&page, [dw / 2.0, dh / 2.0])?;
                    (c.0 - w / 2.0 * r2.0 - size * 0.35 * u2.0, c.1 - w / 2.0 * r2.1 - size * 0.35 * u2.1)
                }
                pos => {
                    let x = match pos {
                        StampPosition::TopLeft | StampPosition::BottomLeft => m,
                        StampPosition::TopCenter | StampPosition::BottomCenter => (dw - w) / 2.0,
                        _ => dw - m - w,
                    };
                    let y = match pos {
                        StampPosition::TopLeft | StampPosition::TopCenter | StampPosition::TopRight => m + size * 0.75,
                        _ => dh - m - size * 0.22,
                    };
                    to_page_point(&page, [x, y])?
                }
            };
            t.set_fill_color(fill)?;
            t.apply_matrix(PdfMatrix::new(r2.0, r2.1, u2.0, u2.1, origin.0, origin.1))?;
            page.objects_mut().add_text_object(t)?;
            page.regenerate_content()?;
        }
        Ok(())
    }
}
