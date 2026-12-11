mod common;
use common::*;
use pdf_core::{StampItem, StampPosition, StampStyle};

fn style(pos: StampPosition) -> StampStyle {
    StampStyle { position: pos, size: 12.0, color: "#e5484d".into(), opacity: 1.0, rotation: 0.0, margin: 36.0, font_family: None, bold: false }
}
fn rects(d: &pdf_core::Document) -> Vec<(u32, [f32; 4], String)> {
    d.text_objects(0).unwrap().into_iter().map(|o| (o.index, o.rect, o.text)).collect()
}

#[test]
fn watermark_does_not_move_other_text() {
    let mut d = open("real-text.pdf");
    let before = rects(&d);
    let s = StampStyle { rotation: 45.0, size: 60.0, opacity: 0.3, ..style(StampPosition::Center) };
    d.stamp_text(&[StampItem { page: 0, text: "DRAFT".into() }], &s).unwrap();
    let after = rects(&d);
    for (i, r, t) in &before {
        let (_, r2, _) = after.iter().find(|(j, _, _)| j == i).unwrap_or_else(|| panic!("{t} vanished"));
        assert!(r.iter().zip(r2).all(|(a, b)| (a - b).abs() < 0.6), "{t} moved: {r:?} -> {r2:?}");
    }
    assert!(d.page_text(0).unwrap().contains("DRAFT"));
}

#[test]
fn page_numbers_land_in_the_displayed_corner_of_a_rotated_page() {
    let mut d = open("rotated.pdf"); // /Rotate 90: displayed 792 × 612
    d.stamp_text(&[StampItem { page: 0, text: "Page 1 of 1".into() }], &style(StampPosition::BottomRight)).unwrap();
    let o = d.text_objects(0).unwrap().into_iter().find(|o| o.text.contains("Page 1 of 1")).unwrap();
    let [x, y, w, h] = o.rect;
    assert!(w > h, "reads left to right as displayed: {o:?}");
    assert!(x + w > 792.0 - 40.0 && x + w < 792.0 - 30.0, "{o:?}");
    assert!(y + h > 612.0 - 40.0 && y + h < 612.0 - 30.0, "{o:?}");
}

#[test]
fn each_page_gets_its_own_text() {
    let mut d = open("three-pages.pdf");
    let items: Vec<StampItem> = (0..3).map(|p| StampItem { page: p, text: format!("ABC{:04}", 7 + p) }).collect();
    d.stamp_text(&items, &style(StampPosition::BottomLeft)).unwrap();
    for p in 0..3 {
        assert!(d.page_text(p).unwrap().contains(&format!("ABC{:04}", 7 + p)));
    }
    let s = d.save().unwrap();
    assert!(open_bytes(s).page_text(2).unwrap().contains("ABC0009"));
}

#[test]
fn transparent_watermark_is_light() {
    let mut d = open("three-pages.pdf");
    let s = StampStyle { size: 80.0, opacity: 0.2, color: "#000000".into(), ..style(StampPosition::Center) };
    d.stamp_text(&[StampItem { page: 0, text: "XXXX".into() }], &s).unwrap();
    let img = d.render(0, 1.0).unwrap();
    let mut darkest = 255u8;
    for y in 370..420u32 {
        for x in 200..400u32 {
            darkest = darkest.min(img.rgba[((y * img.width + x) * 4) as usize]);
        }
    }
    assert!(darkest > 150 && darkest < 250, "light grey, not black: {darkest}");
}
