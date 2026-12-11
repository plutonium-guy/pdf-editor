mod common;
use common::*;
use pdf_core::CandidateKind;

#[test]
fn detects_underscores_and_boxes() {
    let d = open("blank-form.pdf");
    let c = d.detect_fields(0).unwrap();
    let texts: Vec<_> = c.iter().filter(|x| x.kind == CandidateKind::Text).collect();
    let boxes: Vec<_> = c.iter().filter(|x| x.kind == CandidateKind::Checkbox).collect();
    assert_eq!(texts.len(), 3, "{c:?}");
    assert_eq!(boxes.len(), 1, "{c:?}");
    // the Name underscores: right of "Name:", on the line at pdf y≈700 → display y≈92
    let name = texts.iter().find(|t| t.rect[1] < 100.0).unwrap();
    assert!(name.rect[0] > 100.0 && name.rect[2] > 120.0 && name.rect[1] > 70.0, "{name:?}");
    // the empty box: 300 × 50 at (72, 792-610)
    assert!(texts.iter().any(|t| (t.rect[0] - 72.0).abs() < 3.0 && (t.rect[2] - 300.0).abs() < 4.0 && (t.rect[3] - 50.0).abs() < 4.0), "{texts:?}");
    let b = boxes[0].rect;
    assert!((b[0] - 72.0).abs() < 3.0 && (b[2] - 12.0).abs() < 3.0, "{b:?}");
}

#[test]
fn existing_fields_are_not_proposed_again() {
    let d = open("form.pdf");
    assert!(d.detect_fields(0).unwrap().is_empty(), "{:?}", d.detect_fields(0).unwrap());
}
