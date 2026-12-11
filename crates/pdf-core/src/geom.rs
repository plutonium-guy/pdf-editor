//! Conversions between PDF page space (bottom-left origin, unrotated) and display space
//! (top-left origin, points, after /Rotate) — the space the UI and all public APIs use.

use pdfium_render::prelude::*;

/// Sub-point precision: PDFium's device mapping works in integer pixels.
const PRECISION: f32 = 16.0;

fn device_config(page: &PdfPage) -> PdfRenderConfig {
    let w = (page.width().value * PRECISION).round() as i32;
    let h = (page.height().value * PRECISION).round() as i32;
    PdfRenderConfig::new().set_target_size(w, h)
}

/// `[x, y, w, h]` in display space for a rect in page space.
pub fn to_display_rect(page: &PdfPage, r: &PdfRect) -> Result<[f32; 4], PdfiumError> {
    let cfg = device_config(page);
    let (x1, y1) = page.points_to_pixels(r.left(), r.top(), &cfg)?;
    let (x2, y2) = page.points_to_pixels(r.right(), r.bottom(), &cfg)?;
    let (l, rr) = (x1.min(x2) as f32 / PRECISION, x1.max(x2) as f32 / PRECISION);
    let (t, b) = (y1.min(y2) as f32 / PRECISION, y1.max(y2) as f32 / PRECISION);
    Ok([l, t, rr - l, b - t])
}

/// Page-space rect for `[x, y, w, h]` in display space.
pub fn to_page_rect(page: &PdfPage, d: [f32; 4]) -> Result<PdfRect, PdfiumError> {
    let cfg = device_config(page);
    let px = |v: f32| (v * PRECISION).round() as i32;
    let (ax, ay) = page.pixels_to_points(px(d[0]), px(d[1]), &cfg)?;
    let (bx, by) = page.pixels_to_points(px(d[0] + d[2]), px(d[1] + d[3]), &cfg)?;
    Ok(PdfRect::new_from_values(
        ay.value.min(by.value),
        ax.value.min(bx.value),
        ay.value.max(by.value),
        ax.value.max(bx.value),
    ))
}

/// Page-space point for a display-space point.
pub fn to_page_point(page: &PdfPage, p: [f32; 2]) -> Result<(f32, f32), PdfiumError> {
    let cfg = device_config(page);
    let (x, y) = page.pixels_to_points((p[0] * PRECISION).round() as i32, (p[1] * PRECISION).round() as i32, &cfg)?;
    Ok((x.value, y.value))
}
