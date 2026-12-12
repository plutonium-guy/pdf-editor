//! Annotations. pdfium-render cannot write `/NM`, so the engine keeps its own id map: one
//! `Slot` per PDFium annotation, in PDFium's order. Every mutation goes through this module,
//! which keeps the map in step. Annotations created here keep their `AnnotData` so they can
//! be rebuilt (restyle, move, undo); annotations from other programs are "foreign": they can
//! be moved, hidden (deleted) and commented on, never restyled.
//!
//! All geometry in and out is display space (`[x, y, w, h]` points, top-left origin, after
//! /Rotate).

use crate::geom::{to_display_rect, to_page_point, to_page_rect};
use crate::{CoreError, Document};
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub type Rect = [f32; 4];
pub type Point = [f32; 2];

const CREATOR: &str = "PDF Editor";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnnotKind {
    Highlight,
    Underline,
    Strikeout,
    Ink,
    Rect,
    Ellipse,
    Line,
    Arrow,
    Note,
    Text,
    Stamp,
    Image,
    Other,
}

impl AnnotKind {
    fn is_markup(self) -> bool {
        matches!(self, AnnotKind::Highlight | AnnotKind::Underline | AnnotKind::Strikeout)
    }
    fn is_path(self) -> bool {
        matches!(self, AnnotKind::Ink | AnnotKind::Line | AnnotKind::Arrow)
    }
}

/// RGBA8 pixels, row-major, or (when the bytes are a JPEG file rather than width*height*4
/// pixels) a JPEG embedded as it is. Not serialized: the wasm layer passes it as a separate
/// byte array.
#[derive(Debug, Clone, PartialEq)]
pub struct ImageData {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl ImageData {
    pub(crate) fn is_jpeg(&self) -> bool {
        self.rgba.len() != (self.width as usize * self.height as usize * 4) && self.rgba.starts_with(&[0xff, 0xd8, 0xff])
    }
}

/// Colour components in a JPEG's frame header (0 when unreadable).
fn jpeg_components(b: &[u8]) -> u8 {
    let mut i = 2;
    while i + 9 < b.len() && b[i] == 0xff {
        let m = b[i + 1];
        if m == 0xd9 || m == 0xda {
            return 0;
        }
        if (0xc0..=0xcf).contains(&m) && ![0xc4, 0xc8, 0xcc].contains(&m) {
            return b[i + 9];
        }
        i += 2 + ((b[i + 2] as usize) << 8 | b[i + 3] as usize);
    }
    0
}

/// A one-point-square PDF page showing the JPEG `img` stretched over it.
fn jpeg_pdf(img: &ImageData) -> Result<Vec<u8>, CoreError> {
    let space = match jpeg_components(&img.rgba) {
        1 => "DeviceGray",
        3 => "DeviceRGB",
        _ => return Err(CoreError::Invalid("only greyscale and RGB JPEGs can be embedded".into())),
    };
    let content = b"q 1 0 0 1 0 0 cm /Im0 Do Q";
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    let mut obj = |out: &mut Vec<u8>, head: String, stream: Option<&[u8]>| {
        offsets.push(out.len());
        out.extend_from_slice(head.as_bytes());
        if let Some(s) = stream {
            out.extend_from_slice(b"stream\n");
            out.extend_from_slice(s);
            out.extend_from_slice(b"\nendstream");
        }
        out.extend_from_slice(b"\nendobj\n");
    };
    obj(&mut out, "1 0 obj <</Type/Catalog/Pages 2 0 R>>".into(), None);
    obj(&mut out, "2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>>".into(), None);
    obj(&mut out, "3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 1 1]/Resources<</XObject<</Im0 4 0 R>>>>/Contents 5 0 R>>".into(), None);
    obj(
        &mut out,
        format!("4 0 obj <</Type/XObject/Subtype/Image/Width {}/Height {}/ColorSpace/{space}/BitsPerComponent 8/Filter/DCTDecode/Length {}>>", img.width, img.height, img.rgba.len()),
        Some(&img.rgba),
    );
    obj(&mut out, format!("5 0 obj <</Length {}>>", content.len()), Some(content));
    let xref = out.len();
    out.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
    for o in &offsets {
        out.extend_from_slice(format!("{o:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(format!("trailer <</Size 6/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF\n").as_bytes());
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotData {
    pub kind: AnnotKind,
    #[serde(default)]
    pub rect: Option<Rect>,
    #[serde(default)]
    pub rects: Vec<Rect>,
    #[serde(default)]
    pub paths: Vec<Vec<Point>>,
    pub color: String,
    #[serde(default = "one")]
    pub opacity: f32,
    #[serde(default = "one")]
    pub width: f32,
    #[serde(default)]
    pub fill: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub font_size: Option<f32>,
    /// Bundled font family (see `font_load`); Helvetica when absent or not loaded.
    #[serde(default)]
    pub font_family: Option<String>,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub italic: bool,
    /// Quarter turns clockwise the page was rotated after this was drawn: text, stamp and
    /// image content is laid out in its original orientation, turned this much.
    #[serde(default)]
    pub rotation: u32,
    #[serde(skip)]
    pub image: Option<ImageData>,
}

fn one() -> f32 {
    1.0
}

impl AnnotData {
    /// Defaults: black, opaque, 2 pt wide, no geometry.
    pub fn new(kind: AnnotKind) -> Self {
        AnnotData {
            kind,
            rect: None,
            rects: vec![],
            paths: vec![],
            color: "#000000".into(),
            opacity: 1.0,
            width: 2.0,
            fill: None,
            text: None,
            font_size: None,
            font_family: None,
            bold: false,
            italic: false,
            rotation: 0,
            image: None,
        }
    }

    /// The box the UI selects, moves and resizes. Paths are padded so a straight line has area.
    pub fn logical_rect(&self) -> Option<Rect> {
        if let Some(r) = self.rect {
            return Some(r);
        }
        if !self.rects.is_empty() {
            return Some(union(self.rects.iter().copied()));
        }
        let pts: Vec<Point> = self.paths.iter().flatten().copied().collect();
        if pts.is_empty() {
            return None;
        }
        let pad = (self.width / 2.0).max(2.0);
        let r = union(pts.iter().map(|p| [p[0], p[1], 0.0, 0.0]));
        Some([r[0] - pad, r[1] - pad, r[2] + 2.0 * pad, r[3] + 2.0 * pad])
    }

    /// The same geometry after the page turns a quarter clockwise; `h` is the display height
    /// before the turn. Display (x, y) → (h − y, x).
    fn rotated_cw(&self, h: f32) -> AnnotData {
        let mp = |p: Point| [h - p[1], p[0]];
        let mr = |r: Rect| [h - r[1] - r[3], r[0], r[3], r[2]];
        AnnotData {
            rect: self.rect.map(mr),
            rects: self.rects.iter().map(|&r| mr(r)).collect(),
            paths: self.paths.iter().map(|p| p.iter().map(|&q| mp(q)).collect()).collect(),
            rotation: (self.rotation + 1) % 4,
            ..self.clone()
        }
    }

    /// Padding `logical_rect` adds around paths.
    fn path_pad(&self) -> f32 {
        if self.rect.is_none() && self.rects.is_empty() { (self.width / 2.0).max(2.0) } else { 0.0 }
    }

    /// Maps every coordinate so `logical_rect` becomes `to` (translate + scale). For paths the
    /// unpadded box is mapped, so the result's logical rect is exactly `to` and moves invert.
    fn mapped(&self, from: Rect, to: Rect) -> AnnotData {
        let pad = self.path_pad();
        let (from, to) = (expand(from, -pad), expand(to, -pad));
        let to = [to[0], to[1], to[2].max(0.0), to[3].max(0.0)];
        let sx = if from[2].abs() > 0.01 { to[2] / from[2] } else { 1.0 };
        let sy = if from[3].abs() > 0.01 { to[3] / from[3] } else { 1.0 };
        let mp = |p: Point| [to[0] + (p[0] - from[0]) * sx, to[1] + (p[1] - from[1]) * sy];
        let mr = |r: Rect| {
            let a = mp([r[0], r[1]]);
            [a[0], a[1], r[2] * sx, r[3] * sy]
        };
        AnnotData {
            rect: self.rect.map(mr),
            rects: self.rects.iter().map(|&r| mr(r)).collect(),
            paths: self.paths.iter().map(|p| p.iter().map(|&q| mp(q)).collect()).collect(),
            ..self.clone()
        }
    }
}

fn union(mut it: impl Iterator<Item = Rect>) -> Rect {
    let first = it.next().unwrap_or([0.0; 4]);
    let (mut l, mut t, mut r, mut b) = (first[0], first[1], first[0] + first[2], first[1] + first[3]);
    for x in it {
        l = l.min(x[0]);
        t = t.min(x[1]);
        r = r.max(x[0] + x[2]);
        b = b.max(x[1] + x[3]);
    }
    [l, t, r - l, b - t]
}

fn expand(r: Rect, by: f32) -> Rect {
    [r[0] - by, r[1] - by, r[2] + 2.0 * by, r[3] + 2.0 * by]
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotInfo {
    pub id: String,
    pub page: u32,
    pub kind: AnnotKind,
    pub rect: Rect,
    pub own: bool,
    pub data: Option<AnnotData>,
    pub contents: Option<String>,
    pub author: Option<String>,
}

#[derive(Debug, Clone)]
struct Slot {
    id: String,
    data: Option<AnnotData>,
    deleted: bool,
}

/// Engine-side annotation ids, per page, parallel to PDFium's annotation order.
#[derive(Debug, Default, Clone)]
pub(crate) struct AnnotMap {
    pages: HashMap<u32, Vec<Slot>>,
    next: u64,
}

impl AnnotMap {
    /// Forget a page's ids (its annotations changed outside this module, e.g. redaction).
    pub(crate) fn invalidate_page(&mut self, page: u32) {
        self.pages.remove(&page);
    }

    fn taken(&self, id: &str) -> bool {
        self.pages.values().flatten().any(|s| s.id == id)
    }

    fn fresh_id(&mut self) -> String {
        loop {
            self.next += 1;
            let id = format!("a{}", self.next);
            if !self.taken(&id) {
                return id;
            }
        }
    }

    /// Puts back a snapshot's map. The id counter never goes backwards, so ids handed out
    /// after the snapshot (still referenced by redo history) are not issued again.
    pub(crate) fn restore_from(&mut self, saved: &AnnotMap) {
        let next = self.next.max(saved.next);
        *self = saved.clone();
        self.next = next;
    }

    /// Re-keys pages after pages were deleted, inserted or moved: `f(old)` is the new index,
    /// `None` drops the page's ids.
    pub(crate) fn remap_pages(&mut self, f: impl Fn(u32) -> Option<u32>) {
        let old = std::mem::take(&mut self.pages);
        self.pages = old.into_iter().filter_map(|(p, s)| f(p).map(|n| (n, s))).collect();
    }

    /// Own annotations' display geometry after `page` (display height `h` before) turns
    /// `quarter_turns` clockwise. PDF coordinates don't change, so nothing is rebuilt.
    pub(crate) fn rotate_page(&mut self, page: u32, quarter_turns: u32, size: (f32, f32)) {
        let Some(slots) = self.pages.get_mut(&page) else { return };
        for s in slots.iter_mut() {
            let Some(mut d) = s.data.take() else { continue };
            let (mut w, mut h) = size;
            for _ in 0..quarter_turns % 4 {
                d = d.rotated_cw(h);
                std::mem::swap(&mut w, &mut h);
            }
            s.data = Some(d);
        }
    }

    /// After the document was replaced by an edited copy: each page's slots follow their
    /// annotations by signature (type + position), so ids, own data and pending deletes survive
    /// annotations being added, removed or reordered. `sigs(page)` gives the old and new
    /// signature lists (None when the page no longer exists).
    pub(crate) fn realign(&mut self, sigs: impl Fn(u32) -> Option<(Vec<String>, Vec<String>)>) {
        let pages: Vec<u32> = self.pages.keys().copied().collect();
        for p in pages {
            let Some((old, new)) = sigs(p) else {
                self.pages.remove(&p);
                continue;
            };
            let mut prev: Vec<Option<Slot>> = self.pages.remove(&p).unwrap().into_iter().map(Some).collect();
            if prev.len() != old.len() {
                continue; // map out of step with the page: forget it (rebuilt on next use)
            }
            let mut slots = Vec::with_capacity(new.len());
            for sig in &new {
                let found = (0..old.len()).find(|&j| prev[j].is_some() && &old[j] == sig);
                match found {
                    Some(j) => slots.push(prev[j].take().unwrap()),
                    None => {
                        let id = self.fresh_id();
                        slots.push(Slot { id, data: None, deleted: false });
                    }
                }
            }
            self.pages.insert(p, slots);
        }
    }

    pub(crate) fn cached_pages(&self) -> Vec<u32> {
        self.pages.keys().copied().collect()
    }

    /// Records an annotation appended by another module (e.g. a link); returns its new id.
    pub(crate) fn push_slot(&mut self, page: u32) -> String {
        let id = self.fresh_id();
        self.pages.entry(page).or_default().push(Slot { id: id.clone(), data: None, deleted: false });
        id
    }

    pub(crate) fn is_deleted(&self, page: u32, index: usize) -> bool {
        self.pages.get(&page).and_then(|s| s.get(index)).is_some_and(|s| s.deleted)
    }

    /// Id of the annotation at `index` on a page already loaded with `ensure_page`.
    pub(crate) fn slot_id(&self, page: u32, index: usize) -> &str {
        &self.pages[&page][index].id
    }

    pub(crate) fn find(&self, id: &str) -> Option<(u32, usize)> {
        self.pages
            .iter()
            .find_map(|(&p, slots)| slots.iter().position(|s| s.id == id).map(|i| (p, i)))
    }
}

fn parse_color(s: &str, opacity: f32) -> Result<PdfColor, CoreError> {
    let bad = || CoreError::Invalid(format!("bad color {s:?}"));
    let hex = s.strip_prefix('#').filter(|h| h.len() == 6).ok_or_else(bad)?;
    let v = u32::from_str_radix(hex, 16).map_err(|_| bad())?;
    let a = (opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
    Ok(PdfColor::new((v >> 16) as u8, (v >> 8) as u8, v as u8, a))
}

fn kind_of(t: PdfPageAnnotationType) -> Option<AnnotKind> {
    use PdfPageAnnotationType as T;
    match t {
        T::Popup | T::Widget | T::XfaWidget | T::Link => None,
        T::Highlight => Some(AnnotKind::Highlight),
        T::Underline | T::Squiggly => Some(AnnotKind::Underline),
        T::Strikeout => Some(AnnotKind::Strikeout),
        T::Ink => Some(AnnotKind::Ink),
        T::Square => Some(AnnotKind::Rect),
        T::Circle => Some(AnnotKind::Ellipse),
        T::Line => Some(AnnotKind::Line),
        T::Text => Some(AnnotKind::Note),
        T::FreeText => Some(AnnotKind::Text),
        T::Stamp => Some(AnnotKind::Stamp),
        _ => Some(AnnotKind::Other),
    }
}

/// Type + position of every annotation on a page, in order (see `AnnotMap::realign`).
pub(crate) fn annot_sigs(doc: &PdfDocument, page: u32) -> Option<Vec<String>> {
    let p = load_page(doc, page).ok()?;
    Some(
        p.annotations()
            .iter()
            .map(|a| {
                let r = a.bounds().ok();
                let q = |v: Option<f32>| v.map(|x| (x * 2.0).round() as i64).unwrap_or(i64::MIN);
                format!("{:?}|{}|{}|{}|{}", a.annotation_type(), q(r.map(|r| r.left().value)), q(r.map(|r| r.bottom().value)), q(r.map(|r| r.right().value)), q(r.map(|r| r.top().value)))
            })
            .collect(),
    )
}

pub(crate) fn load_page<'d>(doc: &'d PdfDocument<'_>, page: u32) -> Result<PdfPage<'d>, CoreError> {
    if page >= doc.pages().len() as u32 {
        return Err(CoreError::PageOutOfRange(page));
    }
    Ok(doc.pages().get(page as PdfPageIndex)?)
}

fn unknown() -> CoreError {
    CoreError::Invalid("unknown annotation".into())
}

/// Page-space vectors for one display point right and one display point up, so objects
/// drawn in their own upright coordinates appear upright on rotated pages.
struct Frame {
    right: (f32, f32),
    up: (f32, f32),
}

impl Frame {
    fn of(page: &PdfPage) -> Result<Frame, CoreError> {
        let o = to_page_point(page, [0.0, 100.0])?;
        let r = to_page_point(page, [100.0, 100.0])?;
        let u = to_page_point(page, [0.0, 0.0])?;
        let n = |a: (f32, f32)| (((a.0 - o.0) / 100.0).round(), ((a.1 - o.1) / 100.0).round());
        Ok(Frame { right: n(r), up: n(u) })
    }
    /// The frame of content turned `q` quarter turns clockwise.
    fn turned(&self, q: u32) -> Frame {
        let mut f = Frame { right: self.right, up: self.up };
        for _ in 0..q % 4 {
            f = Frame { right: (-f.up.0, -f.up.1), up: f.right };
        }
        f
    }

    /// Matrix placing an object's local (x right, y up) space at display point `at`.
    fn matrix(&self, page: &PdfPage, at: Point, sx: f32, sy: f32) -> Result<PdfMatrix, CoreError> {
        let p = to_page_point(page, at)?;
        Ok(PdfMatrix::new(
            self.right.0 * sx,
            self.right.1 * sx,
            self.up.0 * sy,
            self.up.1 * sy,
            p.0,
            p.1,
        ))
    }
}

/// Fonts are created on the document before any page is borrowed.
struct Fonts {
    regular: PdfFontToken,
    bold: PdfFontToken,
}

impl Fonts {
    /// Text boxes: the chosen face (Helvetica regular/bold otherwise).
    fn text(&self, custom: Option<PdfFontToken>, d: &AnnotData) -> PdfFontToken {
        custom.unwrap_or(if d.bold { self.bold } else { self.regular })
    }
}

fn validate(d: &AnnotData) -> Result<(), CoreError> {
    let need = |ok: bool, what: &str| if ok { Ok(()) } else { Err(CoreError::Invalid(format!("{:?} needs {what}", d.kind))) };
    parse_color(&d.color, d.opacity)?;
    if let Some(f) = &d.fill {
        parse_color(f, d.opacity)?;
    }
    let finite = |v: f32| v.is_finite();
    let all_finite = d.rect.iter().flatten().all(|&v| finite(v))
        && d.rects.iter().flatten().all(|&v| finite(v))
        && d.paths.iter().flatten().flatten().all(|&v| finite(v))
        && finite(d.width)
        && finite(d.opacity);
    need(all_finite, "finite numbers")?;
    match d.kind {
        k if k.is_markup() => need(!d.rects.is_empty(), "rects"),
        k if k.is_path() => need(d.paths.iter().any(|p| p.len() >= 2), "a path of 2+ points"),
        AnnotKind::Image => {
            need(d.rect.is_some(), "rect")?;
            let img = d.image.as_ref().ok_or_else(|| CoreError::Invalid("image missing".into()))?;
            let len_ok = img.width > 0 && img.height > 0 && (img.rgba.len() == (img.width * img.height * 4) as usize || img.is_jpeg());
            need(len_ok, "rgba of width*height*4 bytes")
        }
        AnnotKind::Other => Err(CoreError::Invalid("cannot create 'other'".into())),
        _ => need(d.rect.is_some(), "rect"),
    }
}

/// Creates the PDFium annotation for `d` at the end of the page's annotation list.
#[allow(clippy::too_many_arguments)]
fn build<'p>(
    doc: &PdfDocument<'p>,
    page: &mut PdfPage,
    d: &AnnotData,
    fonts: &Fonts,
    custom: Option<PdfFontToken>,
    custom_regular: Option<PdfFontToken>,
    jpeg: Option<&PdfDocument<'p>>,
) -> Result<(), CoreError> {
    let color = parse_color(&d.color, d.opacity)?;
    let fill = d.fill.as_deref().map(|f| parse_color(f, d.opacity)).transpose()?;
    let width = PdfPoints::new(d.width.max(0.1));
    let q = d.rotation % 4;
    let frame = Frame::of(page)?.turned(q);
    let logical = d.logical_rect().ok_or_else(|| CoreError::Invalid("no geometry".into()))?;

    // `page` is mutably borrowed by the annotation while we build; geometry is converted first.
    let bounds_display = match d.kind {
        k if k.is_markup() => logical,
        AnnotKind::Arrow => expand(logical, head_len(d.width) + d.width),
        _ => expand(logical, d.width / 2.0 + 1.0),
    };
    let bounds = to_page_rect(page, bounds_display)?;
    macro_rules! finish {
        ($a:expr) => {{
            $a.set_creator(CREATOR)?;
            $a.set_is_printed(true)?;
        }};
    }
    macro_rules! markup {
        ($a:expr) => {{
            let mut a = $a;
            for &r in &d.rects {
                let p = to_page_rect(page, r)?;
                // Acrobat order: top-left, top-right, bottom-left, bottom-right.
                let q = PdfQuadPoints::new(p.left(), p.top(), p.right(), p.top(), p.left(), p.bottom(), p.right(), p.bottom());
                a.attachment_points_mut().create_attachment_point_at_end(q)?;
            }
            a.set_bounds(bounds)?;
            a.set_stroke_color(color)?;
            finish!(a);
        }};
    }

    match d.kind {
        AnnotKind::Highlight => markup!(page.annotations_mut().create_highlight_annotation()?),
        AnnotKind::Underline => markup!(page.annotations_mut().create_underline_annotation()?),
        AnnotKind::Strikeout => markup!(page.annotations_mut().create_strikeout_annotation()?),
        AnnotKind::Note => {
            let r = to_page_rect(&*page, d.rect.unwrap())?;
            let mut a = page.annotations_mut().create_text_annotation(d.text.as_deref().unwrap_or(""))?;
            a.set_bounds(r)?;
            a.set_stroke_color(color)?;
            finish!(a);
        }
        AnnotKind::Rect | AnnotKind::Ellipse => {
            let r = to_page_rect(&*page, d.rect.unwrap())?;
            let mut a = page.annotations_mut().create_ink_annotation()?;
            a.set_bounds(bounds)?;
            finish!(a);
            let objs = a.objects_mut();
            if d.kind == AnnotKind::Rect {
                objs.create_path_object_rect(r, Some(color), Some(width), fill)?;
            } else {
                objs.create_path_object_ellipse(r, Some(color), Some(width), fill)?;
            }
        }
        AnnotKind::Ink | AnnotKind::Line | AnnotKind::Arrow => {
            let mut strokes: Vec<Vec<Point>> = d.paths.iter().filter(|p| p.len() >= 2).cloned().collect();
            if d.kind == AnnotKind::Arrow {
                strokes.extend(arrow_head(&strokes[0], d.width));
            }
            let mut paths = Vec::new();
            for s in &strokes {
                let (x0, y0) = to_page_point(&*page, s[0])?;
                let mut p = PdfPagePathObject::new(doc, PdfPoints::new(x0), PdfPoints::new(y0), Some(color), Some(width), None)?;
                for &pt in &s[1..] {
                    let (x, y) = to_page_point(&*page, pt)?;
                    p.line_to(PdfPoints::new(x), PdfPoints::new(y))?;
                }
                p.set_line_cap(PdfPageObjectLineCap::Round)?;
                p.set_line_join(PdfPageObjectLineJoin::Round)?;
                paths.push(p);
            }
            let mut a = page.annotations_mut().create_ink_annotation()?;
            a.set_bounds(bounds)?;
            finish!(a);
            for p in paths {
                a.objects_mut().add_path_object(p)?;
            }
        }
        AnnotKind::Stamp | AnnotKind::Text => {
            let r = d.rect.unwrap();
            let text = d.text.clone().unwrap_or_default();
            let mut objects: Vec<PdfPageObject> = Vec::new();
            if d.kind == AnnotKind::Stamp {
                // First line: the big label; optional second line ("by … · date") in small type.
                let mut lines = text.splitn(2, '\n');
                let label = lines.next().unwrap_or_default().to_uppercase();
                let sub = lines.next().map(str::trim).filter(|s| !s.is_empty());
                let inner = to_page_rect(&*page, expand(r, -1.5))?;
                let border = PdfPagePathObject::new_rect(doc, inner, Some(color), Some(PdfPoints::new(2.5)), None)?;
                objects.push(border.into());
                let (w0, h0) = turned_size(r, q);
                let max_w = w0 * 0.85;
                let bold = custom.unwrap_or(fonts.bold);
                let fit = |text: &str, mut size: f32, font: PdfFontToken| -> Result<(PdfPageTextObject, f32, f32), CoreError> {
                    let mut t = PdfPageTextObject::new(doc, text, font, PdfPoints::new(size))?;
                    let tw = text_width(&t)?;
                    if tw > max_w {
                        size *= max_w / tw;
                        t = PdfPageTextObject::new(doc, text, font, PdfPoints::new(size))?;
                    }
                    let tw = text_width(&t)?;
                    Ok((t, tw, size))
                };
                let (mut t, tw, size) = fit(&label, (h0 * if sub.is_some() { 0.4 } else { 0.5 }).max(4.0), bold)?;
                t.set_fill_color(color)?;
                let baseline = if sub.is_some() { h0 * 0.5 } else { h0 / 2.0 + size * 0.35 };
                t.apply_matrix(frame.matrix(&*page, place(r, q, (w0 - tw) / 2.0, baseline), 1.0, 1.0)?)?;
                objects.push(t.into());
                if let Some(sub) = sub {
                    let (mut s2, sw, _) = fit(sub, (h0 * 0.2).max(3.0), custom_regular.unwrap_or(fonts.regular))?;
                    s2.set_fill_color(color)?;
                    s2.apply_matrix(frame.matrix(&*page, place(r, q, (w0 - sw) / 2.0, h0 * 0.82), 1.0, 1.0)?)?;
                    objects.push(s2.into());
                }
            } else {
                let size = d.font_size.unwrap_or(12.0).max(2.0);
                for (i, line) in text.lines().enumerate() {
                    if line.is_empty() {
                        continue;
                    }
                    let mut t = PdfPageTextObject::new(doc, line, fonts.text(custom, d), PdfPoints::new(size))?;
                    t.set_fill_color(color)?;
                    let at = place(r, q, 2.0, 2.0 + size * (i as f32 * 1.2 + 0.9));
                    t.apply_matrix(frame.matrix(&*page, at, 1.0, 1.0)?)?;
                    objects.push(t.into());
                }
            }
            let mut a = page.annotations_mut().create_stamp_annotation()?;
            a.set_bounds(bounds)?;
            a.set_contents(&text)?;
            finish!(a);
            for o in objects {
                a.objects_mut().add_object(o)?;
            }
        }
        AnnotKind::Image => {
            let r = d.rect.unwrap();
            let img = d.image.as_ref().unwrap();
            // A JPEG arrives as a one-point page showing it (see `jpeg_pdf`); copied in as a
            // form XObject, its DCT stream is kept byte for byte.
            let mut o: PdfPageObject = match jpeg {
                Some(src) => src.pages().get(0)?.objects().copy_into_x_object_form_object(doc)?,
                None => {
                    let buf = image::RgbaImage::from_raw(img.width, img.height, img.rgba.clone())
                        .ok_or_else(|| CoreError::Invalid("bad image".into()))?;
                    PdfPageImageObject::new(doc, &image::DynamicImage::ImageRgba8(buf))?.into()
                }
            };
            // Unit square → display rect, upright: origin at the display bottom-left corner.
            let (w0, h0) = turned_size(r, q);
            o.apply_matrix(frame.matrix(&*page, place(r, q, 0.0, h0), w0, h0)?)?;
            let mut a = page.annotations_mut().create_stamp_annotation()?;
            a.set_bounds(to_page_rect(&*page, r)?)?;
            finish!(a);
            a.objects_mut().add_object(o)?;
        }
        AnnotKind::Other => unreachable!("validated"),
    }
    Ok(())
}

/// Display point of `(lx, ly)` (from the top-left, y down) in the box `r` as it was before
/// `q` clockwise quarter turns; the box's unturned size is `turned_size(r, q)`.
fn place(r: Rect, q: u32, lx: f32, ly: f32) -> Point {
    let [x, y, w, h] = r;
    match q % 4 {
        0 => [x + lx, y + ly],
        1 => [x + w - ly, y + lx],
        2 => [x + w - lx, y + h - ly],
        _ => [x + ly, y + h - lx],
    }
}

fn turned_size(r: Rect, q: u32) -> (f32, f32) {
    if q % 2 == 1 { (r[3], r[2]) } else { (r[2], r[3]) }
}

fn text_width(t: &PdfPageTextObject) -> Result<f32, CoreError> {
    let b = t.bounds()?;
    Ok(b.width().value)
}

fn head_len(width: f32) -> f32 {
    (3.0 * width).max(8.0)
}

/// Two short strokes from the arrow tip (last point of `shaft`), 30° either side.
fn arrow_head(shaft: &[Point], width: f32) -> Vec<Vec<Point>> {
    let tip = shaft[shaft.len() - 1];
    let from = shaft[shaft.len() - 2];
    let (dx, dy) = (tip[0] - from[0], tip[1] - from[1]);
    let len = (dx * dx + dy * dy).sqrt().max(0.001);
    let (ux, uy) = (dx / len, dy / len);
    let l = head_len(width);
    let (c, s) = (30f32.to_radians().cos(), 30f32.to_radians().sin());
    let side = |sign: f32| {
        let (rx, ry) = (ux * c - sign * uy * s, sign * ux * s + uy * c);
        vec![tip, [tip[0] - rx * l, tip[1] - ry * l]]
    };
    vec![side(1.0), side(-1.0)]
}

impl Document<'_> {
    fn fonts(&mut self) -> Fonts {
        let f = self.doc.fonts_mut();
        Fonts { regular: f.helvetica(), bold: f.helvetica_bold() }
    }

    pub(crate) fn ensure_page(&mut self, page: u32) -> Result<(), CoreError> {
        if self.annots.pages.contains_key(&page) {
            return Ok(());
        }
        let n = load_page(&self.doc, page)?.annotations().len();
        let slots = (0..n).map(|_| Slot { id: self.annots.fresh_id(), data: None, deleted: false }).collect();
        self.annots.pages.insert(page, slots);
        Ok(())
    }

    fn locate(&self, id: &str) -> Result<(u32, usize), CoreError> {
        self.annots.find(id).ok_or_else(unknown)
    }

    /// Visible annotations on `page`, bottom to top. Excludes deleted ones and links, popups
    /// and form widgets.
    pub fn annot_list(&mut self, page: u32) -> Result<Vec<crate::AnnotInfo>, CoreError> {
        self.ensure_page(page)?;
        let p = load_page(&self.doc, page)?;
        let slots = &self.annots.pages[&page];
        let mut out = Vec::new();
        for (i, slot) in slots.iter().enumerate() {
            if slot.deleted {
                continue;
            }
            let a = p.annotations().get(i as PdfPageAnnotationIndex)?;
            let Some(mut kind) = kind_of(a.annotation_type()) else { continue };
            if a.is_hidden() {
                continue;
            }
            let rect = match slot.data.as_ref().and_then(|d| d.logical_rect()) {
                Some(r) => r,
                None => to_display_rect(&p, &a.bounds()?)?,
            };
            if let Some(d) = &slot.data {
                kind = d.kind;
            }
            out.push(AnnotInfo {
                id: slot.id.clone(),
                page,
                kind,
                rect,
                own: slot.data.is_some(),
                data: slot.data.clone(),
                contents: a.contents(),
                author: a.creator(),
            });
        }
        Ok(out)
    }

    /// Creates an annotation; `id` reuses a known id (undo of a delete).
    pub fn annot_create(&mut self, page: u32, data: &AnnotData, id: Option<&str>) -> Result<String, CoreError> {
        validate(data)?;
        self.ensure_page(page)?;
        if let Some(id) = id {
            if self.annots.taken(id) {
                return Err(CoreError::Invalid(format!("id {id} already in use")));
            }
        }
        self.append(page, data, None)?;
        let id = match id {
            Some(id) => id.to_string(),
            None => self.annots.fresh_id(),
        };
        self.annots.pages.get_mut(&page).unwrap().push(Slot { id: id.clone(), data: Some(data.clone()), deleted: false });
        Ok(id)
    }

    /// Builds `data` at the end of the page's annotations; on failure removes any partial one.
    fn append(&mut self, page: u32, data: &AnnotData, contents: Option<&str>) -> Result<(), CoreError> {
        let fonts = self.fonts();
        // Stamps draw their first line upper-cased: the subset must cover both cases.
        let raw = data.text.as_deref().unwrap_or("");
        let text = &format!("{raw}{}", raw.to_uppercase());
        let custom = match (&data.font_family, data.kind) {
            (Some(f), AnnotKind::Text) => self.font_token(&crate::fonts::style_key(f, data.bold, data.italic), text),
            // Stamps are bold by design.
            (Some(f), AnnotKind::Stamp) => self.font_token(&crate::fonts::style_key(f, true, data.italic), text),
            _ => None,
        };
        let custom_regular = match (&data.font_family, data.kind) {
            (Some(f), AnnotKind::Stamp) => self.font_token(&crate::fonts::style_key(f, false, false), text),
            _ => None,
        };
        let mut p = load_page(&self.doc, page)?;
        let before = p.annotations().len();
        let jpeg = match &data.image {
            Some(img) if img.is_jpeg() => Some(self.pdfium.load_pdf_from_byte_vec(jpeg_pdf(img)?, None)?),
            _ => None,
        };
        let result = build(&self.doc, &mut p, data, &fonts, custom, custom_regular, jpeg.as_ref()).and_then(|_| {
            if let Some(c) = contents {
                p.annotations_mut().get(before)?.set_contents(c)?;
            }
            Ok(())
        });
        if result.is_err() && p.annotations().len() > before {
            let anns = p.annotations_mut();
            let a = anns.get(before)?;
            anns.delete_annotation(a)?;
        }
        result
    }

    fn remove_at(&mut self, page: u32, index: usize) -> Result<(), CoreError> {
        let mut p = load_page(&self.doc, page)?;
        let anns = p.annotations_mut();
        let a = anns.get(index as PdfPageAnnotationIndex)?;
        anns.delete_annotation(a)?;
        self.annots.pages.get_mut(&page).unwrap().remove(index);
        self.garbage = true;
        Ok(())
    }

    /// Replaces an own annotation with `data`, keeping its id and comment.
    fn rebuild(&mut self, id: &str, data: &AnnotData) -> Result<(), CoreError> {
        validate(data)?;
        let (page, index) = self.locate(id)?;
        let contents = load_page(&self.doc, page)?.annotations().get(index as PdfPageAnnotationIndex)?.contents();
        self.append(page, data, contents.as_deref())?;
        self.remove_at(page, index)?;
        self.annots.pages.get_mut(&page).unwrap().push(Slot { id: id.to_string(), data: Some(data.clone()), deleted: false });
        Ok(())
    }

    fn own_data(&self, id: &str) -> Result<Option<AnnotData>, CoreError> {
        let (page, index) = self.locate(id)?;
        Ok(self.annots.pages[&page][index].data.clone())
    }

    /// Restyles an annotation created in this session (delete + create, same id).
    pub fn annot_update(&mut self, id: &str, data: &AnnotData) -> Result<(), CoreError> {
        let old = self.own_data(id)?.ok_or_else(|| CoreError::Invalid("read-only annotation".into()))?;
        let mut data = data.clone();
        if data.kind == AnnotKind::Image && data.image.is_none() {
            data.image = old.image;
        }
        self.rebuild(id, &data)
    }

    /// Own annotations are removed; foreign ones are hidden until `purge_hidden` (save).
    pub fn annot_delete(&mut self, id: &str) -> Result<(), CoreError> {
        let (page, index) = self.locate(id)?;
        let slot = &self.annots.pages[&page][index];
        if slot.deleted {
            return Err(unknown());
        }
        if slot.data.is_some() {
            return self.remove_at(page, index);
        }
        let p = load_page(&self.doc, page)?;
        p.annotations().get(index as PdfPageAnnotationIndex)?.set_is_hidden(true)?;
        self.annots.pages.get_mut(&page).unwrap()[index].deleted = true;
        Ok(())
    }

    /// Un-hides a deleted foreign annotation (undo).
    pub fn annot_restore(&mut self, id: &str) -> Result<(), CoreError> {
        let (page, index) = self.locate(id)?;
        if !self.annots.pages[&page][index].deleted {
            return Err(CoreError::Invalid("annotation is not deleted".into()));
        }
        let p = load_page(&self.doc, page)?;
        p.annotations().get(index as PdfPageAnnotationIndex)?.set_is_hidden(false)?;
        self.annots.pages.get_mut(&page).unwrap()[index].deleted = false;
        Ok(())
    }

    /// Moves / resizes to `rect` (display space).
    pub fn annot_move(&mut self, id: &str, rect: Rect) -> Result<(), CoreError> {
        if !rect.iter().all(|v| v.is_finite()) || rect[2] < 0.0 || rect[3] < 0.0 {
            return Err(CoreError::Invalid("bad rect".into()));
        }
        if let Some(d) = self.own_data(id)? {
            let from = d.logical_rect().ok_or_else(|| CoreError::Invalid("no geometry".into()))?;
            let moved = d.mapped(from, rect);
            if d.kind == AnnotKind::Image {
                // The bounds are the image rect; PDFium refits the appearance, so no rebuild
                // (and no second copy of the pixels in the file).
                let (page, index) = self.locate(id)?;
                let p = load_page(&self.doc, page)?;
                p.annotations().get(index as PdfPageAnnotationIndex)?.set_bounds(to_page_rect(&p, rect)?)?;
                self.annots.pages.get_mut(&page).unwrap()[index].data = Some(moved);
                return Ok(());
            }
            return self.rebuild(id, &moved);
        }
        let (page, index) = self.locate(id)?;
        let p = load_page(&self.doc, page)?;
        let mut a = p.annotations().get(index as PdfPageAnnotationIndex)?;
        a.set_bounds(to_page_rect(&p, rect)?)?;
        Ok(())
    }

    pub fn annot_set_contents(&mut self, id: &str, text: &str) -> Result<(), CoreError> {
        let (page, index) = self.locate(id)?;
        let p = load_page(&self.doc, page)?;
        p.annotations().get(index as PdfPageAnnotationIndex)?.set_contents(text)?;
        Ok(())
    }

    /// Physically removes hidden (deleted) foreign annotations; returns their ids.
    pub fn purge_hidden(&mut self) -> Result<Vec<String>, CoreError> {
        let mut purged = Vec::new();
        let mut pages: Vec<u32> = self.annots.pages.keys().copied().collect();
        pages.sort();
        for page in pages {
            let doomed: Vec<usize> = self.annots.pages[&page].iter().enumerate().filter(|(_, s)| s.deleted).map(|(i, _)| i).collect();
            for &i in doomed.iter().rev() {
                purged.push(self.annots.pages[&page][i].id.clone());
                self.remove_at(page, i)?;
            }
        }
        purged.reverse();
        Ok(purged)
    }
}
