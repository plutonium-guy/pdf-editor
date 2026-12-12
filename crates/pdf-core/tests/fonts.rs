mod common;
use common::*;
use pdf_core::{AnnotData, AnnotKind};

fn font(file: &str) -> Vec<u8> {
    std::fs::read(root().join("public/fonts").join(file)).expect("run `npm run fetch:fonts` first")
}

fn text_box(text: &str, family: Option<&str>, bold: bool) -> AnnotData {
    AnnotData {
        rect: Some([72.0, 100.0, 400.0, 40.0]),
        text: Some(text.into()),
        font_size: Some(20.0),
        font_family: family.map(Into::into),
        bold,
        color: "#000000".into(),
        ..AnnotData::new(AnnotKind::Text)
    }
}

fn dark(img: &pdf_core::Rendered, r: [u32; 4]) -> usize {
    let mut n = 0;
    for y in r[1]..r[1] + r[3] {
        for x in r[0]..r[0] + r[2] {
            let i = ((y * img.width + x) * 4) as usize;
            if (img.rgba[i] as u32 + img.rgba[i + 1] as u32 + img.rgba[i + 2] as u32) < 300 {
                n += 1;
            }
        }
    }
    n
}

#[test]
fn text_box_with_embedded_font_round_trips() {
    let mut d = open("three-pages.pdf");
    d.font_load("Lato|regular", font("Lato-regular.ttf")).unwrap();
    d.annot_create(0, &text_box("Café ŞĞ", Some("Lato"), false), None).unwrap();
    let img = d.render(0, 1.0).unwrap();
    assert!(dark(&img, [72, 100, 200, 40]) > 100, "glyphs render");
    let saved = d.save().unwrap();
    assert!(saved.windows(9).any(|w| w == b"FontFile2"), "font program embedded");
    // The text box is a stamp with text objects, so the text is page-annotation content:
    // flatten and extract to check the characters survived.
    let mut r = open_bytes(saved);
    let flat = open_bytes(r.flattened_copy().unwrap());
    let text = flat.page_text(0).unwrap().replace('\u{a0}', " ");
    assert!(text.contains("Café ŞĞ"), "{text:?}");
    let _ = r.annot_list(0).unwrap();
}

#[test]
fn bold_style_uses_bold_face_and_survives_reload() {
    let mut d = open("three-pages.pdf");
    d.font_load("Lato|bold", font("Lato-bold.ttf")).unwrap();
    let id = d.annot_create(0, &text_box("Heavy", Some("Lato"), true), None).unwrap();
    // A page operation reloads the document; the registered font must still work.
    let snap = d.snapshot().unwrap();
    d.restore(&snap).unwrap();
    let mut data = d.annot_list(0).unwrap().into_iter().find(|a| a.id == id).unwrap().data.unwrap();
    data.color = "#2050e0".into();
    d.annot_update(&id, &data).unwrap();
    assert!(d.save().unwrap().windows(9).any(|w| w == b"FontFile2"));
}

#[test]
fn unknown_family_falls_back_to_helvetica() {
    let mut d = open("three-pages.pdf");
    d.annot_create(0, &text_box("Plain", Some("Nope"), false), None).unwrap();
    let img = d.render(0, 1.0).unwrap();
    assert!(dark(&img, [72, 100, 200, 40]) > 50);
}

fn flat_text(saved: Vec<u8>) -> String {
    let r = open_bytes(saved);
    open_bytes(r.flattened_copy().unwrap()).page_text(0).unwrap().replace('\u{a0}', " ")
}

#[test]
fn loading_fonts_alone_does_not_grow_the_file() {
    let mut d = open("three-pages.pdf");
    let base = d.save().unwrap().len();
    d.font_load("Lato|regular", font("Lato-regular.ttf")).unwrap();
    d.font_load("Liberation Sans|regular", font("LiberationSans-regular.ttf")).unwrap();
    let after = d.save().unwrap().len();
    assert!(after < base + 1024, "{base} → {after}");
}

#[test]
fn text_box_embeds_a_small_subset_of_the_font() {
    let mut d = open("three-pages.pdf");
    let base = d.save().unwrap().len();
    d.font_load("Lato|regular", font("Lato-regular.ttf")).unwrap();
    d.annot_create(0, &text_box("Hello world, café", Some("Lato"), false), None).unwrap();
    let img = d.render(0, 1.0).unwrap();
    assert!(dark(&img, [72, 100, 200, 40]) > 100, "glyphs render");
    let saved = d.save().unwrap();
    assert!(saved.len() < base + 60_000, "{base} → {} (full font is 657 KB)", saved.len());
    assert!(flat_text(saved).contains("Hello world, café"));
}

#[test]
fn text_outside_the_first_subset_still_renders_and_extracts() {
    let mut d = open("three-pages.pdf");
    d.font_load("Lato|regular", font("Lato-regular.ttf")).unwrap();
    d.annot_create(0, &text_box("abc", Some("Lato"), false), None).unwrap();
    let mut second = text_box("Ωμέγα ŞĞ €", Some("Lato"), false);
    second.rect = Some([72.0, 300.0, 400.0, 40.0]);
    d.annot_create(0, &second, None).unwrap();
    let img = d.render(0, 1.0).unwrap();
    assert!(dark(&img, [72, 300, 200, 40]) > 100, "new glyphs render");
    let text = flat_text(d.save().unwrap());
    assert!(text.contains("abc") && text.contains("Ωμέγα ŞĞ €"), "{text:?}");
}

#[test]
fn many_text_boxes_share_one_subset() {
    let mut d = open("three-pages.pdf");
    let base = d.save().unwrap().len();
    d.font_load("Liberation Sans|regular", font("LiberationSans-regular.ttf")).unwrap();
    for i in 0..10 {
        let mut t = text_box(&format!("Line number {i}"), Some("Liberation Sans"), false);
        t.rect = Some([72.0, 60.0 + i as f32 * 50.0, 400.0, 40.0]);
        d.annot_create(0, &t, None).unwrap();
    }
    let saved = d.save().unwrap();
    assert!(saved.len() < base + 80_000, "{base} → {}", saved.len());
}

#[test]
fn stamp_capitals_outside_the_base_set_survive() {
    let mut d = open("three-pages.pdf");
    d.font_load("Lato|bold", font("Lato-bold.ttf")).unwrap();
    d.font_load("Lato|regular", font("Lato-regular.ttf")).unwrap();
    let stamp = AnnotData {
        rect: Some([72.0, 100.0, 300.0, 50.0]),
        text: Some("zażółć œuvre".into()),
        font_family: Some("Lato".into()),
        color: "#e5484d".into(),
        ..AnnotData::new(AnnotKind::Stamp)
    };
    d.annot_create(0, &stamp, None).unwrap();
    let text = flat_text(d.save().unwrap());
    assert!(text.contains("ZAŻÓŁĆ ŒUVRE"), "{text:?}");
}
