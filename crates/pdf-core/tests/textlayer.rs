mod common;
use common::*;
use pdf_core::OcrWord;

fn word(text: &str, rect: [f32; 4]) -> OcrWord {
    OcrWord { text: text.into(), rect }
}

#[test]
fn text_layer_is_invisible_and_searchable() {
    let mut d = open("scan.pdf");
    let before = d.render(0, 1.0).unwrap().rgba;
    d.add_text_layer(0, &[word("Invoice", [100.0, 100.0, 120.0, 24.0]), word("2048", [230.0, 100.0, 60.0, 24.0])]).unwrap();
    assert_eq!(d.render(0, 1.0).unwrap().rgba, before, "nothing visible changes");
    let t = d.page_text(0).unwrap();
    assert!(t.contains("Invoice") && t.contains("2048"), "{t:?}");
    let mut r = open_bytes(d.save().unwrap());
    assert!(r.page_text(0).unwrap().contains("Invoice"));
    assert_eq!(r.search("invoice", false).unwrap().len(), 1);
}

#[test]
fn text_layer_on_rotated_page() {
    let mut d = open("rotated.pdf"); // displayed 792 × 612
    let rect = [400.0, 300.0, 150.0, 30.0];
    d.add_text_layer(0, &[word("Rotated", rect)]).unwrap();
    let o = d.text_objects(0).unwrap().into_iter().find(|o| o.text == "Rotated").unwrap();
    let [x, y, w, h] = o.rect;
    assert!((x - rect[0]).abs() < 2.0 && (w - rect[2]).abs() < 3.0, "horizontal extent: {:?}", o.rect);
    let (cy, want) = (y + h / 2.0, rect[1] + rect[3] / 2.0);
    assert!((cy - want).abs() < rect[3] / 4.0 && h > rect[3] * 0.5 && h < rect[3] * 1.3, "vertical: {:?}", o.rect);
}

#[test]
fn content_render_leaves_out_annotations_and_fields() {
    let d = open("annotated.pdf");
    assert_ne!(d.render(0, 1.0).unwrap().rgba, d.render_content(0, 1.0).unwrap().rgba);
    let f = open("form.pdf");
    assert_ne!(f.render(0, 1.0).unwrap().rgba, f.render_content(0, 1.0).unwrap().rgba, "widgets are left out");
    let plain = open("three-pages.pdf");
    assert_eq!(plain.render(0, 1.0).unwrap().rgba, plain.render_content(0, 1.0).unwrap().rgba);
}
