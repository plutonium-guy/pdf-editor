mod common;
use common::*;
use pdf_core::{AnnotData, AnnotKind, ImageData, Rendered};

type Rect = [f32; 4];

fn px(img: &Rendered, x: u32, y: u32) -> [u8; 3] {
    let i = ((y * img.width + x) * 4) as usize;
    [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]]
}
fn is_white(c: [u8; 3]) -> bool {
    c.iter().all(|&v| v > 245)
}
fn lum(c: [u8; 3]) -> u32 {
    (c[0] as u32 * 3 + c[1] as u32 * 6 + c[2] as u32) / 10
}
/// Darkest pixel in the 3×3 block around (x, y) is darker than 200.
fn dark_near(img: &Rendered, x: u32, y: u32) -> bool {
    (x - 1..=x + 1).flat_map(|xx| (y - 1..=y + 1).map(move |yy| (xx, yy))).any(|(xx, yy)| lum(px(img, xx, yy)) < 200)
}
fn count(img: &Rendered, r: Rect, pred: impl Fn([u8; 3]) -> bool) -> usize {
    let mut n = 0;
    for y in r[1] as u32..(r[1] + r[3]) as u32 {
        for x in r[0] as u32..(r[0] + r[2]) as u32 {
            if pred(px(img, x, y)) {
                n += 1;
            }
        }
    }
    n
}
fn render(d: &pdf_core::Document, page: u32) -> Rendered {
    d.render(page, 1.0).unwrap()
}
fn reddish(c: [u8; 3]) -> bool {
    c[0] > 170 && c[1] < 130 && c[2] < 130
}
fn bluish(c: [u8; 3]) -> bool {
    c[2] > 180 && c[0] < 130
}
fn assert_close_rect(got: Rect, want: Rect, tol: f32) {
    assert!(got.iter().zip(want.iter()).all(|(a, b)| (a - b).abs() <= tol), "got {got:?}, want {want:?}");
}

fn shape(kind: AnnotKind, rect: Rect) -> AnnotData {
    AnnotData { rect: Some(rect), color: "#e5484d".into(), width: 3.0, ..AnnotData::new(kind) }
}
fn path(kind: AnnotKind, pts: &[[f32; 2]], width: f32) -> AnnotData {
    AnnotData { paths: vec![pts.to_vec()], color: "#17181c".into(), width, ..AnnotData::new(kind) }
}
fn alpha_rects(d: &pdf_core::Document, page: usize) -> Vec<Rect> {
    d.search("alpha", false).unwrap()[page].rects.clone()
}
fn page1_line(d: &pdf_core::Document) -> Rect {
    let r = &d.search("Page 1 alpha", false).unwrap()[0].rects;
    r[0]
}

#[test]
fn lists_foreign_annotations() {
    let mut d = open("annotated.pdf");
    let l = d.annot_list(0).unwrap();
    assert_eq!(l.len(), 2);
    let sq = l.iter().find(|a| a.contents.as_deref() == Some("Check this")).unwrap();
    assert!(!sq.own);
    assert_eq!(sq.kind, AnnotKind::Rect);
    assert_eq!(sq.author.as_deref(), Some("Alice"));
    assert_close_rect(sq.rect, [100.0, 192.0, 200.0, 100.0], 1.0);
    let note = l.iter().find(|a| a.kind == AnnotKind::Note).unwrap();
    assert_eq!(note.contents.as_deref(), Some("A note"));
    assert!(d.annot_list(1).unwrap().is_empty());
}

#[test]
fn highlight_renders_and_round_trips() {
    let mut d = open("three-pages.pdf");
    let line = page1_line(&d);
    let data = AnnotData { rects: vec![line], color: "#ffd400".into(), opacity: 0.5, ..AnnotData::new(AnnotKind::Highlight) };
    let id = d.annot_create(0, &data, None).unwrap();
    let img = render(&d, 0);
    let yellow = count(&img, line, |c| c[0] > 200 && c[1] > 180 && c[2] < 170);
    assert!(yellow as f32 > line[2] * line[3] * 0.3, "yellow pixels: {yellow}");
    let l = d.annot_list(0).unwrap();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].id, id);
    assert!(l[0].own);
    assert_close_rect(l[0].rect, line, 1.0);

    let mut d2 = open_bytes(d.save().unwrap());
    let l2 = d2.annot_list(0).unwrap();
    assert_eq!(l2.len(), 1);
    assert_eq!(l2[0].kind, AnnotKind::Highlight);
    assert!(!l2[0].own, "annotations from a previous session are foreign");
    assert_close_rect(l2[0].rect, line, 1.5);
}

#[test]
fn underline_and_strikeout_render() {
    for kind in [AnnotKind::Underline, AnnotKind::Strikeout] {
        let mut d = open("three-pages.pdf");
        let line = page1_line(&d);
        let band = if kind == AnnotKind::Underline {
            [line[0], line[1] + line[3] - 3.0, line[2], 5.0]
        } else {
            [line[0], line[1] + line[3] / 2.0 - 2.0, line[2], 4.0]
        };
        let dark = |c: [u8; 3]| lum(c) < 160;
        let before = count(&render(&d, 0), band, dark);
        let data = AnnotData { rects: vec![line], color: "#17181c".into(), ..AnnotData::new(kind) };
        d.annot_create(0, &data, None).unwrap();
        let after = count(&render(&d, 0), band, dark);
        assert!(after as f32 > before as f32 + line[2] * 0.5, "{kind:?}: before {before}, after {after}");
    }
}

#[test]
fn rect_renders_stroke_not_fill() {
    let mut d = open("three-pages.pdf");
    d.annot_create(0, &shape(AnnotKind::Rect, [100.0, 100.0, 200.0, 100.0]), None).unwrap();
    let img = render(&d, 0);
    assert!(reddish(px(&img, 100, 150)), "{:?}", px(&img, 100, 150));
    assert!(is_white(px(&img, 200, 150)));
}

#[test]
fn rect_with_fill_renders_fill() {
    let mut d = open("three-pages.pdf");
    let data = AnnotData { fill: Some("#3d63ff".into()), ..shape(AnnotKind::Rect, [100.0, 100.0, 200.0, 100.0]) };
    d.annot_create(0, &data, None).unwrap();
    assert!(bluish(px(&render(&d, 0), 200, 150)));
}

#[test]
fn ellipse_renders() {
    let mut d = open("three-pages.pdf");
    d.annot_create(0, &shape(AnnotKind::Ellipse, [100.0, 300.0, 200.0, 100.0]), None).unwrap();
    let img = render(&d, 0);
    assert!(dark_near(&img, 298, 350), "rightmost edge drawn");
    assert!(is_white(px(&img, 103, 303)), "bbox corner empty");
}

#[test]
fn ink_renders_path() {
    let mut d = open("three-pages.pdf");
    d.annot_create(0, &path(AnnotKind::Ink, &[[50.0, 50.0], [150.0, 50.0]], 4.0), None).unwrap();
    let img = render(&d, 0);
    assert!(lum(px(&img, 100, 50)) < 100);
    assert!(is_white(px(&img, 100, 60)));
}

#[test]
fn arrow_has_head() {
    let mut d = open("three-pages.pdf");
    d.annot_create(0, &path(AnnotKind::Arrow, &[[50.0, 300.0], [250.0, 300.0]], 3.0), None).unwrap();
    let img = render(&d, 0);
    assert!(lum(px(&img, 150, 300)) < 100, "shaft");
    assert!(dark_near(&img, 244, 296), "upper head stroke");
    assert!(dark_near(&img, 244, 304), "lower head stroke");
    let mut plain = open("three-pages.pdf");
    plain.annot_create(0, &path(AnnotKind::Line, &[[50.0, 300.0], [250.0, 300.0]], 3.0), None).unwrap();
    assert!(!dark_near(&render(&plain, 0), 244, 295), "a line has no head");
}

#[test]
fn note_has_contents() {
    let mut d = open("three-pages.pdf");
    let data = AnnotData { rect: Some([500.0, 40.0, 20.0, 20.0]), text: Some("Hello".into()), color: "#ffd400".into(), ..AnnotData::new(AnnotKind::Note) };
    let id = d.annot_create(0, &data, None).unwrap();
    let l = d.annot_list(0).unwrap();
    let n = l.iter().find(|a| a.id == id).unwrap();
    assert_eq!(n.kind, AnnotKind::Note);
    assert_eq!(n.contents.as_deref(), Some("Hello"));
    assert!(n.own);
    assert!(count(&render(&d, 0), [500.0, 40.0, 20.0, 20.0], |c| !is_white(c)) > 20, "note icon drawn");
}

#[test]
fn text_box_renders_text() {
    let mut d = open("three-pages.pdf");
    let r = [72.0, 400.0, 300.0, 40.0];
    let data = AnnotData { rect: Some(r), text: Some("Hello box".into()), font_size: Some(14.0), color: "#17181c".into(), ..AnnotData::new(AnnotKind::Text) };
    let id = d.annot_create(0, &data, None).unwrap();
    assert!(count(&render(&d, 0), r, |c| lum(c) < 128) > 20, "text drawn inside the box");
    let l = d.annot_list(0).unwrap();
    assert_eq!(l.iter().find(|a| a.id == id).unwrap().contents.as_deref(), Some("Hello box"));
}

#[test]
fn stamp_renders_label() {
    let mut d = open("three-pages.pdf");
    let r = [100.0, 600.0, 150.0, 44.0];
    let data = AnnotData { rect: Some(r), text: Some("Approved".into()), color: "#30a46c".into(), ..AnnotData::new(AnnotKind::Stamp) };
    d.annot_create(0, &data, None).unwrap();
    assert!(count(&render(&d, 0), r, |c| !is_white(c)) > 200);
}

#[test]
fn image_annotation_renders_pixels() {
    let mut d = open("three-pages.pdf");
    let mut rgba = vec![0u8; 4 * 4 * 4];
    for p in rgba.chunks_mut(4) {
        p[3] = 255;
    }
    let data = AnnotData { rect: Some([100.0, 600.0, 80.0, 40.0]), image: Some(ImageData { width: 4, height: 4, rgba }), ..AnnotData::new(AnnotKind::Image) };
    d.annot_create(0, &data, None).unwrap();
    let img = render(&d, 0);
    assert!(lum(px(&img, 140, 620)) < 60);
    assert!(is_white(px(&img, 140, 650)));
}

#[test]
fn transparent_image_pixels_stay_transparent() {
    let mut d = open("three-pages.pdf");
    // left half opaque black, right half fully transparent
    let mut rgba = vec![0u8; 4 * 2 * 4];
    for (i, p) in rgba.chunks_mut(4).enumerate() {
        p[3] = if i % 4 < 2 { 255 } else { 0 };
    }
    let data = AnnotData { rect: Some([100.0, 600.0, 80.0, 40.0]), image: Some(ImageData { width: 4, height: 2, rgba }), ..AnnotData::new(AnnotKind::Image) };
    d.annot_create(0, &data, None).unwrap();
    let img = render(&d, 0);
    assert!(lum(px(&img, 115, 620)) < 60);
    assert!(is_white(px(&img, 165, 620)));
}

#[test]
fn create_on_rotated_page_lands_in_display_space() {
    let mut d = open("rotated.pdf");
    let r = [100.0, 100.0, 120.0, 60.0];
    d.annot_create(0, &shape(AnnotKind::Rect, r), None).unwrap();
    let img = render(&d, 0);
    assert_eq!(img.width, 792);
    assert!(reddish(px(&img, 100, 130)), "{:?}", px(&img, 100, 130));
    assert!(reddish(px(&img, 160, 100)), "{:?}", px(&img, 160, 100));
    assert_close_rect(d.annot_list(0).unwrap()[0].rect, r, 2.5);
}

#[test]
fn delete_own_removes() {
    let mut d = open("three-pages.pdf");
    let id = d.annot_create(0, &shape(AnnotKind::Rect, [100.0, 100.0, 200.0, 100.0]), None).unwrap();
    d.annot_delete(&id).unwrap();
    assert!(d.annot_list(0).unwrap().is_empty());
    assert!(is_white(px(&render(&d, 0), 100, 150)));
}

fn square_id(d: &mut pdf_core::Document) -> String {
    d.annot_list(0).unwrap().into_iter().find(|a| a.kind == AnnotKind::Rect).unwrap().id
}

#[test]
fn delete_foreign_hides_and_restore_unhides() {
    let mut d = open("annotated.pdf");
    assert!(reddish(px(&render(&d, 0), 100, 242)));
    let id = square_id(&mut d);
    d.annot_delete(&id).unwrap();
    assert_eq!(d.annot_list(0).unwrap().len(), 1);
    assert!(is_white(px(&render(&d, 0), 100, 242)));
    d.annot_restore(&id).unwrap();
    assert_eq!(d.annot_list(0).unwrap().len(), 2);
    assert!(reddish(px(&render(&d, 0), 100, 242)));
}

#[test]
fn purge_hidden_removes_physically() {
    let mut d = open("annotated.pdf");
    let id = square_id(&mut d);
    d.annot_delete(&id).unwrap();
    assert_eq!(d.purge_hidden().unwrap(), vec![id.clone()]);
    assert!(d.purge_hidden().unwrap().is_empty());
    let mut d2 = open_bytes(d.save().unwrap());
    assert_eq!(d2.annot_list(0).unwrap().len(), 1);
    assert_eq!(d.annot_restore(&id).unwrap_err().code(), "invalid");
}

#[test]
fn update_rebuilds_with_same_id() {
    let mut d = open("three-pages.pdf");
    let id = d.annot_create(0, &shape(AnnotKind::Rect, [100.0, 100.0, 200.0, 100.0]), None).unwrap();
    let blue = AnnotData { color: "#3d63ff".into(), ..shape(AnnotKind::Rect, [100.0, 100.0, 200.0, 100.0]) };
    d.annot_update(&id, &blue).unwrap();
    let l = d.annot_list(0).unwrap();
    assert_eq!(l.len(), 1);
    assert_eq!(l[0].id, id);
    assert_eq!(l[0].data.as_ref().unwrap().color, "#3d63ff");
    assert!(bluish(px(&render(&d, 0), 100, 150)));
}

#[test]
fn update_foreign_is_rejected() {
    let mut d = open("annotated.pdf");
    let id = square_id(&mut d);
    let e = d.annot_update(&id, &shape(AnnotKind::Rect, [0.0, 0.0, 10.0, 10.0])).unwrap_err();
    assert_eq!(e.code(), "invalid");
}

#[test]
fn move_changes_rect_and_rendering() {
    let mut d = open("three-pages.pdf");
    let id = d.annot_create(0, &shape(AnnotKind::Rect, [100.0, 100.0, 200.0, 100.0]), None).unwrap();
    d.annot_move(&id, [300.0, 300.0, 100.0, 100.0]).unwrap();
    let img = render(&d, 0);
    assert!(is_white(px(&img, 100, 150)));
    assert!(reddish(px(&img, 300, 350)));
    let l = d.annot_list(0).unwrap();
    assert_close_rect(l[0].rect, [300.0, 300.0, 100.0, 100.0], 1.0);
    assert_close_rect(l[0].data.as_ref().unwrap().rect.unwrap(), [300.0, 300.0, 100.0, 100.0], 0.01);

    let mut f = open("annotated.pdf");
    let sid = square_id(&mut f);
    f.annot_move(&sid, [300.0, 400.0, 200.0, 100.0]).unwrap();
    let img = render(&f, 0);
    assert!(is_white(px(&img, 100, 242)));
    assert!(reddish(px(&img, 300, 450)), "{:?}", px(&img, 300, 450));
}

#[test]
fn move_ink_moves_its_strokes() {
    let mut d = open("three-pages.pdf");
    let id = d.annot_create(0, &path(AnnotKind::Ink, &[[50.0, 50.0], [150.0, 50.0]], 4.0), None).unwrap();
    let r = d.annot_list(0).unwrap()[0].rect;
    d.annot_move(&id, [r[0], r[1] + 200.0, r[2], r[3]]).unwrap();
    let img = render(&d, 0);
    assert!(is_white(px(&img, 100, 50)));
    assert!(lum(px(&img, 100, 250)) < 100);
}

#[test]
fn set_contents_updates_comment() {
    let mut d = open("annotated.pdf");
    let id = square_id(&mut d);
    d.annot_set_contents(&id, "Fixed").unwrap();
    assert_eq!(d.annot_list(0).unwrap().iter().find(|a| a.id == id).unwrap().contents.as_deref(), Some("Fixed"));
}

#[test]
fn create_with_given_id_reuses_it() {
    let mut d = open("three-pages.pdf");
    let a = d.annot_create(0, &shape(AnnotKind::Rect, [10.0, 10.0, 50.0, 50.0]), Some("a99")).unwrap();
    assert_eq!(a, "a99");
    let b = d.annot_create(0, &shape(AnnotKind::Rect, [10.0, 100.0, 50.0, 50.0]), None).unwrap();
    assert_ne!(b, "a99");
    assert_ne!(b, a);
}

#[test]
fn unknown_id_errors() {
    assert_eq!(open("three-pages.pdf").annot_delete("zzz").unwrap_err().code(), "invalid");
}

#[test]
fn bad_input_is_invalid_not_panic() {
    let mut d = open("three-pages.pdf");
    let no_rect = AnnotData::new(AnnotKind::Rect);
    assert_eq!(d.annot_create(0, &no_rect, None).unwrap_err().code(), "invalid");
    let bad_color = AnnotData { color: "red".into(), ..shape(AnnotKind::Rect, [10.0, 10.0, 50.0, 50.0]) };
    assert_eq!(d.annot_create(0, &bad_color, None).unwrap_err().code(), "invalid");
    let bad_img = AnnotData { rect: Some([1.0, 1.0, 5.0, 5.0]), image: Some(ImageData { width: 4, height: 4, rgba: vec![0; 3] }), ..AnnotData::new(AnnotKind::Image) };
    assert_eq!(d.annot_create(0, &bad_img, None).unwrap_err().code(), "invalid");
    assert_eq!(d.annot_create(9, &shape(AnnotKind::Rect, [10.0, 10.0, 50.0, 50.0]), None).unwrap_err().code(), "page_out_of_range");
}

#[test]
fn annotations_survive_save_in_other_reader_terms() {
    let mut d = open("three-pages.pdf");
    let alpha = alpha_rects(&d, 2)[0];
    let all = vec![
        AnnotData { rects: vec![alpha], color: "#ffd400".into(), opacity: 0.5, ..AnnotData::new(AnnotKind::Highlight) },
        shape(AnnotKind::Rect, [50.0, 150.0, 80.0, 60.0]),
        shape(AnnotKind::Ellipse, [150.0, 150.0, 80.0, 60.0]),
        path(AnnotKind::Ink, &[[260.0, 160.0], [330.0, 200.0]], 3.0),
        path(AnnotKind::Line, &[[350.0, 160.0], [420.0, 200.0]], 3.0),
        path(AnnotKind::Arrow, &[[450.0, 160.0], [520.0, 200.0]], 3.0),
        AnnotData { rect: Some([50.0, 250.0, 20.0, 20.0]), text: Some("n".into()), color: "#ffd400".into(), ..AnnotData::new(AnnotKind::Note) },
        AnnotData { rect: Some([100.0, 250.0, 200.0, 30.0]), text: Some("Box text".into()), font_size: Some(14.0), color: "#17181c".into(), ..AnnotData::new(AnnotKind::Text) },
        AnnotData { rect: Some([320.0, 250.0, 150.0, 44.0]), text: Some("Draft".into()), color: "#e5484d".into(), ..AnnotData::new(AnnotKind::Stamp) },
    ];
    for a in &all {
        d.annot_create(2, a, None).unwrap();
    }
    let mut d2 = open_bytes(d.save().unwrap());
    let l = d2.annot_list(2).unwrap();
    assert_eq!(l.len(), all.len());
    let img = render(&d2, 2);
    for a in &l {
        assert!(count(&img, a.rect, |c| !is_white(c)) > 0, "{:?} at {:?} rendered nothing", a.kind, a.rect);
    }
}

#[test]
fn move_foreign_ink_after_reload() {
    let mut d = open("three-pages.pdf");
    d.annot_create(0, &path(AnnotKind::Ink, &[[50.0, 50.0], [150.0, 50.0]], 4.0), None).unwrap();
    let mut f = open_bytes(d.save().unwrap());
    let a = f.annot_list(0).unwrap().remove(0);
    assert!(!a.own);
    let r = a.rect;
    f.annot_move(&a.id, [r[0], r[1] + 200.0, r[2], r[3]]).unwrap();
    let img = render(&f, 0);
    assert!(is_white(px(&img, 100, 50)), "old position cleared");
    assert!(lum(px(&img, 100, 250)) < 100, "stroke drawn at new position");
}

#[test]
fn move_foreign_image_stamp_after_reload() {
    let mut d = open("three-pages.pdf");
    let rgba = [0u8, 0, 0, 255].repeat(16);
    let data = AnnotData { rect: Some([100.0, 600.0, 80.0, 40.0]), image: Some(ImageData { width: 4, height: 4, rgba }), ..AnnotData::new(AnnotKind::Image) };
    d.annot_create(0, &data, None).unwrap();
    let mut f = open_bytes(d.save().unwrap());
    let a = f.annot_list(0).unwrap().remove(0);
    assert_eq!(a.kind, AnnotKind::Stamp);
    f.annot_move(&a.id, [300.0, 300.0, 160.0, 80.0]).unwrap();
    let img = render(&f, 0);
    assert!(is_white(px(&img, 140, 620)), "old position cleared");
    assert!(lum(px(&img, 380, 340)) < 60, "image drawn at new position");
    assert!(lum(px(&img, 455, 375)) < 60, "and scaled to the new size");
}

fn noise_image(w: u32, h: u32) -> ImageData {
    let mut s: u32 = 12345;
    let rgba = (0..w * h * 4)
        .map(|i| {
            s = s.wrapping_mul(1103515245).wrapping_add(12345);
            if i % 4 == 3 { 255 } else { (s >> 16) as u8 }
        })
        .collect();
    ImageData { width: w, height: h, rgba }
}

#[test]
fn save_drops_deleted_and_superseded_annotation_data() {
    let base = open("three-pages.pdf").save().unwrap().len();
    let img = |r: Rect| AnnotData { rect: Some(r), image: Some(noise_image(200, 200)), ..AnnotData::new(AnnotKind::Image) };

    // deleted image leaves nothing behind
    let mut d = open("three-pages.pdf");
    let id = d.annot_create(0, &img([100.0, 100.0, 100.0, 100.0]), None).unwrap();
    let one = d.save().unwrap().len() - base;
    assert!(one > 100_000, "noise image is big: {one}");
    d.annot_delete(&id).unwrap();
    let after = d.save().unwrap().len();
    assert!(after < base + 10_000, "deleted image still in file: {after} vs base {base}");

    // moving / restyling keeps one copy
    let mut d = open("three-pages.pdf");
    let id = d.annot_create(0, &img([100.0, 100.0, 100.0, 100.0]), None).unwrap();
    for i in 0..5 {
        d.annot_move(&id, [100.0 + i as f32 * 10.0, 100.0, 100.0, 100.0]).unwrap();
    }
    let rid = d.annot_create(0, &shape(AnnotKind::Rect, [300.0, 300.0, 50.0, 50.0]), None).unwrap();
    for c in ["#3d63ff", "#30a46c", "#e5484d"] {
        d.annot_update(&rid, &AnnotData { color: c.into(), ..shape(AnnotKind::Rect, [300.0, 300.0, 50.0, 50.0]) }).unwrap();
    }
    let size = d.save().unwrap().len() - base;
    assert!(size < one * 3 / 2, "moves duplicated the image: {size} vs one {one}");
    // saved file still has both annotations
    let mut d2 = open_bytes(d.save().unwrap());
    assert_eq!(d2.annot_list(0).unwrap().len(), 2);
}

#[test]
fn save_after_delete_keeps_password() {
    let mut d = open_pw("encrypted.pdf", "secret");
    let id = d.annot_create(0, &shape(AnnotKind::Rect, [10.0, 10.0, 50.0, 50.0]), None).unwrap();
    d.annot_delete(&id).unwrap();
    let bytes = d.save().unwrap();
    assert_eq!(pdf_core::Document::open(pdfium(), bytes.clone(), None).err().unwrap().code(), "password_required");
    pdf_core::Document::open(pdfium(), bytes, Some("secret")).unwrap();
}

#[test]
fn resize_and_back_restores_path_points() {
    let mut d = open("three-pages.pdf");
    let pts = vec![[100.0, 100.0], [200.0, 150.0]];
    let id = d.annot_create(0, &AnnotData { paths: vec![pts.clone()], color: "#17181c".into(), width: 2.0, ..AnnotData::new(AnnotKind::Ink) }, None).unwrap();
    let l = d.annot_list(0).unwrap()[0].rect;
    let half = [l[0], l[1], l[2] / 2.0, l[3] / 2.0];
    d.annot_move(&id, half).unwrap();
    assert_close_rect(d.annot_list(0).unwrap()[0].rect, half, 0.01);
    d.annot_move(&id, l).unwrap();
    let got = d.annot_list(0).unwrap()[0].data.clone().unwrap().paths[0].clone();
    for (g, w) in got.iter().zip(pts.iter()) {
        assert!((g[0] - w[0]).abs() < 0.01 && (g[1] - w[1]).abs() < 0.01, "{got:?}");
    }
}

#[test]
fn jpeg_image_is_embedded_as_jpeg() {
    let mut d = open("three-pages.pdf");
    // photo.jpg: 160×100, left half red, right half blue. The bytes are the JPEG file itself.
    let jpeg = fixture("photo.jpg");
    let data = AnnotData { rect: Some([100.0, 300.0, 160.0, 100.0]), image: Some(ImageData { width: 160, height: 100, rgba: jpeg }), ..AnnotData::new(AnnotKind::Image) };
    d.annot_create(0, &data, None).unwrap();
    let img = render(&d, 0);
    let [r, _, b] = px(&img, 140, 350);
    assert!(r > 180 && b < 120, "left half red: {:?}", px(&img, 140, 350));
    let [r, _, b] = px(&img, 230, 350);
    assert!(b > 180 && r < 120, "right half blue");
    let saved = d.save().unwrap();
    assert!(saved.windows(9).any(|w| w == b"DCTDecode"), "stored as JPEG");
}
