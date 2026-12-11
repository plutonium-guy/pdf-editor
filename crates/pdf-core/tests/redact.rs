mod common;
use common::*;
use pdf_core::REDACT_DPI;

fn secret_rects(d: &pdf_core::Document) -> Vec<[f32; 4]> {
    d.search("SECRET-TOKEN-42", false).unwrap()[0].rects.clone()
}

#[test]
fn redacted_text_not_extractable_after_save() {
    let mut d = open("three-pages.pdf");
    let r = secret_rects(&d);
    d.redact_rasterize(1, &r).unwrap();
    let d2 = open_bytes(d.save().unwrap());
    assert!(!d2.page_text(1).unwrap().contains("SECRET"));
    assert!(!d2.page_text(1).unwrap().contains("alpha"), "whole page is rasterized");
    assert!(d2.page_text(0).unwrap().contains("Page 1 alpha"), "other pages untouched");
    assert!(d2.page_text(2).unwrap().contains("Page 3 alpha"), "other pages untouched");
    assert!(!String::from_utf8_lossy(&d.save().unwrap()).contains("SECRET-TOKEN"), "no raw bytes left");
}

#[test]
fn redacted_area_is_black() {
    let mut d = open("three-pages.pdf");
    let r = secret_rects(&d)[0];
    d.redact_rasterize(1, &[r]).unwrap();
    let d2 = open_bytes(d.save().unwrap());
    let img = d2.render(1, 1.0).unwrap();
    let (cx, cy) = ((r[0] + r[2] / 2.0) as u32, (r[1] + r[3] / 2.0) as u32);
    let i = ((cy * img.width + cx) * 4) as usize;
    assert_eq!(&img.rgba[i..i + 3], &[0, 0, 0]);
    // A spot well away from any text stays white.
    let j = ((700 * img.width + 500) * 4) as usize;
    assert_eq!(&img.rgba[j..j + 3], &[255, 255, 255]);
}

#[test]
fn redacted_page_still_shows_unredacted_content() {
    let mut d = open("three-pages.pdf");
    d.redact_rasterize(1, &secret_rects(&d)).unwrap();
    let img = open_bytes(d.save().unwrap()).render(1, 1.0).unwrap();
    // "Page 2 alpha" drawn at x=72, baseline y=700 (bottom-left) → rows ~75..92 from top.
    let dark = (75..95u32).flat_map(|y| (72..200u32).map(move |x| (x, y)))
        .filter(|&(x, y)| img.rgba[((y * img.width + x) * 4) as usize] < 100)
        .count();
    assert!(dark > 50, "expected visible text pixels, got {dark}");
}

#[test]
fn redact_keeps_page_size() {
    let mut d = open("mixed-sizes.pdf");
    let before = d.page_size(1).unwrap();
    d.redact_rasterize(1, &[[10.0, 10.0, 50.0, 50.0]]).unwrap();
    assert_close(open_bytes(d.save().unwrap()).page_size(1).unwrap(), before);
}

#[test]
fn redact_rotated_page_keeps_orientation() {
    let mut d = open("rotated.pdf");
    let r = d.search("Rotated", false).unwrap()[0].rects.clone();
    d.redact_rasterize(0, &r).unwrap();
    let d2 = open_bytes(d.save().unwrap());
    assert_close(d2.page_size(0).unwrap(), (792.0, 612.0));
    assert!(!d2.page_text(0).unwrap().contains("Rotated"));
    let img = d2.render(0, 1.0).unwrap();
    let (cx, cy) = ((r[0][0] + r[0][2] / 2.0) as u32, (r[0][1] + r[0][3] / 2.0) as u32);
    let i = ((cy * img.width + cx) * 4) as usize;
    assert_eq!(&img.rgba[i..i + 3], &[0, 0, 0], "black box lands where the text was displayed");
}

#[test]
fn redact_empty_rects_is_error() {
    assert_eq!(open("three-pages.pdf").redact_rasterize(1, &[]).unwrap_err().code(), "invalid");
}

#[test]
fn redact_out_of_range_page() {
    assert_eq!(
        open("three-pages.pdf").redact_rasterize(7, &[[0.0, 0.0, 1.0, 1.0]]).unwrap_err().code(),
        "page_out_of_range"
    );
}

#[test]
fn redacted_page_stays_under_size_cap() {
    let mut d = open("three-pages.pdf");
    d.redact_rasterize(1, &secret_rects(&d)).unwrap();
    assert!(d.save().unwrap().len() < 3 * 1024 * 1024);
    assert_eq!(REDACT_DPI, 200.0);
}

#[test]
fn redact_resets_annotation_ids_on_that_page() {
    let mut d = open("annotated.pdf");
    let before = d.annot_list(0).unwrap();
    assert!(!before.is_empty());
    let own = d
        .annot_create(1, &pdf_core::AnnotData { rect: Some([10.0, 10.0, 20.0, 20.0]), color: "#e5484d".into(), ..pdf_core::AnnotData::new(pdf_core::AnnotKind::Rect) }, None)
        .unwrap();
    d.redact_rasterize(0, &[[100.0, 100.0, 50.0, 50.0]]).unwrap();
    assert!(d.annot_list(0).unwrap().is_empty(), "annotations were burned into the image");
    assert!(before.iter().all(|a| d.annot_delete(&a.id).is_err()), "old ids are gone");
    assert!(d.annot_list(1).unwrap().iter().any(|a| a.id == own), "other pages keep their ids");
    let fresh = d
        .annot_create(0, &pdf_core::AnnotData { rect: Some([10.0, 10.0, 20.0, 20.0]), color: "#e5484d".into(), ..pdf_core::AnnotData::new(pdf_core::AnnotKind::Rect) }, None)
        .unwrap();
    assert_eq!(d.annot_list(0).unwrap().len(), 1);
    assert!(before.iter().all(|a| a.id != fresh));
}
