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
    let undo_a = d.text_edit(1, a.index, &TextEdit { text: "Changed".into(), font_family: Some("Lato".into()), bold: Some(true), ..Default::default() }).unwrap();
    d.annot_create(1, &pdf_core::AnnotData { rect: Some([10.0, 10.0, 20.0, 20.0]), color: "#e5484d".into(), ..pdf_core::AnnotData::new(pdf_core::AnnotKind::Rect) }, None).unwrap();
    d.text_edit(1, b.index, &edit("HIDDEN")).unwrap();
    d.text_restore(&undo_a).unwrap();
    let t = d.page_text(1).unwrap();
    assert!(t.contains("Page 2 alpha") && !t.contains("Changed") && t.contains("HIDDEN"), "{t:?}");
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
