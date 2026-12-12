mod common;
use common::*;
use pdf_core::{CoreError, Document, TextEdit, TextObjInfo};

fn lato(d: &mut Document, style: &str) {
    let bytes = std::fs::read(root().join(format!("public/fonts/Lato-{style}.ttf"))).expect("npm run fetch:fonts");
    d.font_load(&format!("Lato|{style}"), bytes).unwrap();
}
fn find(d: &Document, page: u32, text: &str) -> TextObjInfo {
    d.text_objects(page).unwrap().into_iter().find(|o| o.text.contains(text)).unwrap_or_else(|| panic!("no {text}"))
}
fn edit(text: &str) -> TextEdit {
    TextEdit { text: text.into(), ..Default::default() }
}
fn reddish_count(img: &pdf_core::Rendered, r: [f32; 4]) -> usize {
    let mut n = 0;
    for y in r[1] as u32..(r[1] + r[3]) as u32 {
        for x in r[0] as u32..(r[0] + r[2]) as u32 {
            let i = ((y * img.width + x) * 4) as usize;
            if img.rgba[i] > 170 && img.rgba[i + 1] < 130 && img.rgba[i + 2] < 130 {
                n += 1;
            }
        }
    }
    n
}

#[test]
fn lists_text_objects_with_rects() {
    let d = open("three-pages.pdf");
    let o = find(&d, 0, "Page 1 alpha");
    let [x, y, w, h] = o.rect;
    assert!((x - 72.0).abs() < 2.0 && y > 60.0 && y < 95.0 && w > 100.0 && h > 10.0 && h < 40.0, "{o:?}");
    assert!(o.font.contains("Helvetica"), "{o:?}");
    assert!((o.size - 24.0).abs() < 0.5);
    assert_eq!(o.color, "#000000");
    assert!(o.editable);
    assert_eq!(d.text_object_at(0, [x + 5.0, y + h / 2.0]).unwrap().unwrap().index, o.index);
    assert!(d.text_object_at(0, [500.0, 500.0]).unwrap().is_none());
}

#[test]
fn edit_text_changes_extracted_text() {
    let mut d = open("three-pages.pdf");
    let o = find(&d, 0, "Page 1 alpha");
    d.text_edit(0, o.index, &edit("Page one beta")).unwrap();
    let t = d.page_text(0).unwrap();
    assert!(t.contains("Page one beta") && !t.contains("alpha"), "{t:?}");
    let r = open_bytes(d.save().unwrap());
    assert!(r.page_text(0).unwrap().contains("Page one beta"));
}

#[test]
fn edit_text_style_size_color() {
    let mut d = open("three-pages.pdf");
    let o = find(&d, 0, "Page 1 alpha");
    d.text_edit(0, o.index, &TextEdit { text: o.text.clone(), size: Some(30.0), color: Some("#e5484d".into()), ..Default::default() }).unwrap();
    let n = find(&d, 0, "Page 1 alpha");
    assert!((n.size - 30.0).abs() < 0.5, "{n:?}");
    assert_eq!(n.color, "#e5484d");
    let img = d.render(0, 1.0).unwrap();
    assert!(reddish_count(&img, n.rect) > 100);
}

#[test]
fn edit_text_missing_glyph_reports_chars() {
    let mut d = open("three-pages.pdf");
    let o = find(&d, 0, "Page 1 alpha");
    match d.text_edit(0, o.index, &edit("Şehir ve İstanbul")) {
        Err(CoreError::MissingGlyphs(c)) => assert_eq!(c, "Şİ"),
        other => panic!("{other:?}"),
    }
    assert!(d.page_text(0).unwrap().contains("Page 1 alpha"), "unchanged on failure");
}

#[test]
fn edit_with_bundled_font_after_missing_glyph() {
    let mut d = open("three-pages.pdf");
    lato(&mut d, "regular");
    let o = find(&d, 0, "Page 1 alpha");
    d.text_edit(0, o.index, &TextEdit { text: "Şehir".into(), font_family: Some("Lato".into()), ..Default::default() }).unwrap();
    let t = d.page_text(0).unwrap();
    assert!(t.contains("Şehir") && !t.contains("Page 1 alpha"), "{t:?}");
    let n = find(&d, 0, "Şehir");
    assert!(n.font.contains("Lato"), "{n:?}");
    let saved = d.save().unwrap();
    assert!(saved.windows(9).any(|w| w == b"FontFile2"));
    assert!(open_bytes(saved).page_text(0).unwrap().contains("Şehir"));
}

#[test]
fn undo_text_edit_after_other_edits() {
    let mut d = open("three-pages.pdf");
    lato(&mut d, "bold");
    let a = find(&d, 1, "Page 2 alpha");
    let b = find(&d, 1, "SECRET");
    let snap = d.snapshot().unwrap();
    d.text_edit(1, a.index, &TextEdit { text: "Changed".into(), font_family: Some("Lato".into()), bold: Some(true), ..Default::default() }).unwrap();
    d.annot_create(1, &pdf_core::AnnotData { rect: Some([10.0, 10.0, 20.0, 20.0]), color: "#e5484d".into(), ..pdf_core::AnnotData::new(pdf_core::AnnotKind::Rect) }, None).unwrap();
    d.text_edit(1, b.index, &edit("HIDDEN")).unwrap();
    d.restore(&snap).unwrap();
    let t = d.page_text(1).unwrap();
    assert!(t.contains("Page 2 alpha") && t.contains("SECRET") && !t.contains("Changed"), "{t:?}");
    let back = find(&d, 1, "Page 2 alpha");
    assert!(back.font.contains("Helvetica") && (back.size - 24.0).abs() < 0.5, "{back:?}");
}

#[test]
fn edit_on_rotated_page() {
    let mut d = open("rotated-lines.pdf");
    let o = find(&d, 0, "First secret line");
    assert!(o.rect[2] < o.rect[3], "runs top-to-bottom in display space: {o:?}");
    d.text_edit(0, o.index, &edit("First public line")).unwrap();
    assert!(d.page_text(0).unwrap().contains("First public line"));
}

#[test]
fn replace_all_across_pages() {
    let mut d = open("three-pages.pdf");
    let r = d.replace_text("alpha", "omega", false, None).unwrap();
    assert_eq!((r.replaced, r.missing), (3, 0));
    for p in 0..3 {
        let t = d.page_text(p).unwrap();
        assert!(t.contains("omega") && !t.contains("alpha"), "{t:?}");
    }
    assert!(!(0..3).any(|p| d.page_text(p).unwrap().contains("alpha")));
}

#[test]
fn replace_respects_case() {
    let mut d = open("three-pages.pdf");
    assert_eq!(d.replace_text("ALPHA", "x", true, None).unwrap().replaced, 0);
    assert_eq!(d.replace_text("ALPHA", "Beta", false, None).unwrap().replaced, 3);
    assert!(d.page_text(0).unwrap().contains("Page 1 Beta"));
}

#[test]
fn replace_on_one_page_only() {
    let mut d = open("three-pages.pdf");
    let r = d.replace_text("alpha", "gamma", false, Some(1)).unwrap();
    assert_eq!(r.replaced, 1);
    assert!(d.page_text(1).unwrap().contains("gamma"));
    assert!(d.page_text(0).unwrap().contains("alpha"));
}

#[test]
fn replace_missing_glyph_uses_loaded_fallback_or_skips() {
    let mut d = open("three-pages.pdf");
    let r = d.replace_text("alpha", "Şık", false, Some(0)).unwrap();
    assert_eq!((r.replaced, r.missing), (0, 1), "no fallback font loaded");
    let bytes = std::fs::read(root().join("public/fonts/LiberationSans-regular.ttf")).unwrap();
    d.font_load("Liberation Sans|regular", bytes).unwrap();
    let r = d.replace_text("alpha", "Şık", false, Some(0)).unwrap();
    assert_eq!(r.replaced, 1);
    assert!(d.page_text(0).unwrap().contains("Page 1 Şık"));
}

#[test]
fn replace_at_point_only_touches_that_line() {
    let mut d = open("three-pages.pdf");
    let o = find(&d, 1, "SECRET");
    let at = [o.rect[0] + 2.0, o.rect[1] + o.rect[3] / 2.0];
    let r = d.replace_text_at("e", "3", false, Some(1), Some(at)).unwrap();
    assert!(r.replaced >= 2);
    let t = d.page_text(1).unwrap();
    assert!(t.contains("S3CR3T") && t.contains("Page 2 alpha"), "{t:?}");
}

#[test]
fn image_objects_and_delete() {
    let mut d = open("scan.pdf");
    let imgs = d.image_objects(0).unwrap();
    assert_eq!(imgs.len(), 1);
    let [x, y, w, h] = imgs[0].rect;
    assert!((x - 100.0).abs() < 1.0 && (y - 92.0).abs() < 1.0 && (w - 300.0).abs() < 1.0 && (h - 200.0).abs() < 1.0, "{:?}", imgs[0]);
    assert_eq!(d.image_object_at(0, [250.0, 190.0]).unwrap().map(|i| i.index), Some(imgs[0].index));
    let before = d.save().unwrap().len();
    d.image_delete(0, imgs[0].index).unwrap();
    assert!(d.image_objects(0).unwrap().is_empty());
    let img = d.render(0, 1.0).unwrap();
    let i = ((190 * img.width + 250) * 4) as usize;
    assert!(img.rgba[i] > 250 && img.rgba[i + 1] > 250 && img.rgba[i + 2] > 250, "image gone");
    let after = d.save().unwrap();
    assert!(after.len() < before, "image data dropped from the file");
}

// ---- real-world text (real-text.pdf) ----

fn rects(d: &Document) -> Vec<(u32, [f32; 4])> {
    d.text_objects(0).unwrap().into_iter().filter(|o| !o.text.is_empty()).map(|o| (o.index, o.rect)).collect()
}
fn same_layout(a: &[(u32, [f32; 4])], b: &[(u32, [f32; 4])], skip: u32) -> bool {
    a.iter().filter(|(i, _)| *i != skip).all(|(i, r)| b.iter().any(|(j, q)| j == i && r.iter().zip(q).all(|(x, y)| (x - y).abs() < 0.6)))
}

#[test]
fn kerned_line_edit_never_damages_the_page() {
    let mut d = open("real-text.pdf");
    let o = find(&d, 0, "science");
    let before_text = d.page_text(0).unwrap();
    let before = rects(&d);
    match d.text_edit(0, o.index, &edit("Hello world of scienc.")) {
        Ok(()) => {
            assert!(d.page_text(0).unwrap().contains("Hello world of scienc."));
            assert!(same_layout(&before, &rects(&d), o.index), "other lines kept their layout");
        }
        Err(e) => {
            assert!(matches!(e.code(), "missing_glyphs" | "layout_changed"), "{e:?}");
            assert_eq!(d.page_text(0).unwrap(), before_text, "a refused edit leaves the page exactly as it was");
            assert!(same_layout(&before, &rects(&d), u32::MAX));
        }
    }
}

#[test]
fn editing_one_line_never_reflows_the_others() {
    let mut d = open("real-text.pdf");
    let o = find(&d, 0, "Plain editable line");
    let before = rects(&d);
    let before_text = d.page_text(0).unwrap();
    match d.text_edit(0, o.index, &edit("Plain edited line")) {
        Ok(()) => assert!(same_layout(&before, &rects(&d), o.index), "{:?} vs {:?}", before, rects(&d)),
        Err(e) => {
            assert_eq!(e.code(), "layout_changed");
            assert_eq!(d.page_text(0).unwrap(), before_text);
        }
    }
}

#[test]
fn missing_space_glyph_is_reported_as_space() {
    let mut d = open("real-text.pdf");
    let o = find(&d, 0, "science");
    // all letters exist in the line; only the space between words is not a glyph here
    if let Err(pdf_core::CoreError::MissingGlyphs(c)) = d.text_edit(0, o.index, &edit("Hello world")) {
        assert_eq!(c, " ", "only the space is missing");
    }
}

#[test]
fn rotated_text_has_a_real_size() {
    let d = open("real-text.pdf");
    let o = find(&d, 0, "Rotated line");
    assert!((o.size - 16.0).abs() < 0.5, "{o:?}");
}

#[test]
fn invisible_ocr_text_is_not_editable() {
    let d = open("real-text.pdf");
    let o = find(&d, 0, "Invisible OCR layer");
    assert!(!o.editable, "{o:?}");
    let [x, y, w, h] = o.rect;
    assert!(d.text_object_at(0, [x + w / 2.0, y + h / 2.0]).unwrap().is_none());
}

#[test]
fn replace_all_never_damages_the_page() {
    let mut d = open("real-text.pdf");
    let before = rects(&d);
    let r = d.replace_text("e", "E", false, None).unwrap();
    let t = d.page_text(0).unwrap();
    assert!(t.contains("Hello") || t.contains("HEllo"), "{t:?}");
    // whatever was replaced, nothing else moved
    let after = rects(&d);
    for (i, r0) in &before {
        if let Some((_, r1)) = after.iter().find(|(j, _)| j == i) {
            let o = d.text_objects(0).unwrap().into_iter().find(|o| o.index == *i).unwrap();
            if !o.text.contains('E') {
                assert!(r0.iter().zip(r1).all(|(x, y)| (x - y).abs() < 0.6), "untouched line moved: {o:?}");
            }
        }
    }
    assert!(r.replaced + r.missing + r.skipped >= 1, "{r:?}");
}

#[test]
fn reflow_can_be_accepted_and_reports_how_many_lines_move() {
    let mut d = open("real-text.pdf");
    let o = find(&d, 0, "Plain editable line");
    match d.text_edit(0, o.index, &edit("Plain edited line")) {
        Err(pdf_core::CoreError::LayoutChanged(n)) => assert!(n >= 1, "{n}"),
        other => panic!("{other:?}"),
    }
    d.text_edit(0, o.index, &TextEdit { text: "Plain edited line".into(), allow_reflow: true, ..Default::default() }).unwrap();
    assert!(d.page_text(0).unwrap().contains("Plain edited line"));
}

#[test]
fn re_editing_text_set_in_a_bundled_font_grows_its_subset() {
    let mut d = open("three-pages.pdf");
    lato(&mut d, "regular");
    let o = find(&d, 0, "Page 1 alpha");
    d.text_edit(0, o.index, &TextEdit { text: "Hello".into(), font_family: Some("Lato".into()), ..Default::default() }).unwrap();
    let o = find(&d, 0, "Hello");
    d.text_edit(0, o.index, &edit("Hello ł Ω")).unwrap();
    let o = find(&d, 0, "Hello");
    assert!(o.text.replace('\u{a0}', " ").contains("Hello ł Ω") && o.font.contains("Lato"), "{o:?}");
}

