mod common;
use common::*;
use pdf_core::{AnnotData, AnnotKind, CoreError, Document, Rendered, MAX_BYTES};

type Rect = [f32; 4];

fn texts(d: &Document) -> Vec<String> {
    (0..d.page_count()).map(|i| d.page_text(i).unwrap()).collect()
}
fn assert_order(d: &Document, want: &[&str]) {
    let t = texts(d);
    assert_eq!(t.len(), want.len(), "{t:?}");
    for (got, w) in t.iter().zip(want) {
        assert!(got.contains(w), "{t:?} vs {want:?}");
    }
}
fn count(img: &Rendered, r: Rect, pred: impl Fn([u8; 3]) -> bool) -> usize {
    let mut n = 0;
    for y in r[1] as u32..(r[1] + r[3]) as u32 {
        for x in r[0] as u32..(r[0] + r[2]) as u32 {
            let i = ((y * img.width + x) * 4) as usize;
            if pred([img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]]) {
                n += 1;
            }
        }
    }
    n
}
fn reddish(c: [u8; 3]) -> bool {
    c[0] > 170 && c[1] < 130 && c[2] < 130
}
fn bluish(c: [u8; 3]) -> bool {
    c[2] > 150 && c[0] < 120
}
fn red_rect(r: Rect) -> AnnotData {
    AnnotData { rect: Some(r), color: "#e5484d".into(), width: 4.0, ..AnnotData::new(AnnotKind::Rect) }
}
fn close(a: Rect, b: Rect) -> bool {
    a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1.0)
}

#[test]
fn delete_pages_removes_and_keeps_order() {
    let mut d = open("three-pages.pdf");
    d.delete_pages(&[1]).unwrap();
    assert_order(&d, &["Page 1 alpha", "Page 3 alpha"]);
    assert!(matches!(d.delete_pages(&[5]), Err(CoreError::PageOutOfRange(5))));
}

#[test]
fn cannot_delete_all_pages() {
    let mut d = open("three-pages.pdf");
    match d.delete_pages(&[2, 0, 1, 1]) {
        Err(CoreError::Invalid(m)) => assert_eq!(m, "A PDF needs at least one page"),
        other => panic!("{other:?}"),
    }
    assert_eq!(d.page_count(), 3);
}

#[test]
fn rotate_pages_changes_display_size() {
    let mut d = open("three-pages.pdf");
    d.rotate_pages(&[0, 2], 1).unwrap();
    assert_close(d.page_size(0).unwrap(), (792.0, 612.0));
    assert_close(d.page_size(1).unwrap(), (612.0, 792.0));
    d.rotate_pages(&[0], -1).unwrap();
    assert_close(d.page_size(0).unwrap(), (612.0, 792.0));
    d.rotate_pages(&[1], 2).unwrap();
    assert_close(d.page_size(1).unwrap(), (612.0, 792.0));
    let sizes = d.page_sizes().unwrap();
    assert_eq!(sizes.len(), 3);
    assert_close(sizes[2], (792.0, 612.0));
    let mut r = open_bytes(d.save().unwrap());
    assert_close(r.page_size(2).unwrap(), (792.0, 612.0));
    assert!(matches!(r.rotate_pages(&[0], 0), Ok(())));
}

#[test]
fn rotate_keeps_own_annotations_in_place() {
    let mut d = open("three-pages.pdf");
    let id = d.annot_create(0, &red_rect([100.0, 100.0, 200.0, 50.0]), None).unwrap();
    d.rotate_pages(&[0], 1).unwrap();
    // Quarter turn clockwise on a 612×792 page: (x, y) → (792 − y, x).
    let want = [642.0, 100.0, 50.0, 200.0];
    let a = d.annot_list(0).unwrap().into_iter().find(|a| a.id == id).unwrap();
    assert!(close(a.rect, want), "{:?}", a.rect);
    let img = d.render(0, 1.0).unwrap();
    assert_eq!((img.width, img.height), (792, 612));
    assert!(count(&img, [638.0, 120.0, 8.0, 160.0], reddish) > 100, "left edge red after rotate");
    let mut blue = a.data.clone().unwrap();
    blue.color = "#2050e0".into();
    d.annot_update(&id, &blue).unwrap();
    let img = d.render(0, 1.0).unwrap();
    assert!(count(&img, [638.0, 120.0, 8.0, 160.0], bluish) > 100, "restyle lands in the same place");
    assert!(count(&img, [638.0, 120.0, 8.0, 160.0], reddish) == 0);
}

#[test]
fn insert_blank_at_index() {
    let mut d = open("three-pages.pdf");
    d.insert_blank(1, (300.0, 400.0)).unwrap();
    assert_eq!(d.page_count(), 4);
    assert_close(d.page_size(1).unwrap(), (300.0, 400.0));
    assert!(d.page_text(1).unwrap().trim().is_empty());
    assert!(d.page_text(2).unwrap().contains("Page 2 alpha"));
    let img = d.render(1, 1.0).unwrap();
    assert!(img.rgba.iter().all(|&b| b == 255), "blank page is white");
    assert!(matches!(d.insert_blank(9, (10.0, 10.0)), Err(CoreError::PageOutOfRange(9))));
}

#[test]
fn move_pages_permutation() {
    let mut d = open("three-pages.pdf");
    d.move_pages(&[2, 0, 1]).unwrap();
    assert_order(&d, &["Page 3 alpha", "Page 1 alpha", "Page 2 alpha"]);
    let r = open_bytes(d.save().unwrap());
    assert_order(&r, &["Page 3 alpha", "Page 1 alpha", "Page 2 alpha"]);
}

#[test]
fn move_rejects_non_permutation() {
    let mut d = open("three-pages.pdf");
    assert!(matches!(d.move_pages(&[0, 0, 1]), Err(CoreError::Invalid(_))));
    assert!(matches!(d.move_pages(&[0, 1]), Err(CoreError::Invalid(_))));
    assert!(matches!(d.move_pages(&[0, 1, 3]), Err(CoreError::Invalid(_))));
    assert_order(&d, &["Page 1 alpha", "Page 2 alpha", "Page 3 alpha"]);
}

#[test]
fn annotation_ids_follow_moved_pages() {
    let mut d = open("three-pages.pdf");
    let id = d.annot_create(2, &red_rect([50.0, 50.0, 40.0, 40.0]), None).unwrap();
    d.move_pages(&[2, 0, 1]).unwrap();
    assert!(d.annot_list(0).unwrap().iter().any(|a| a.id == id));
    assert!(d.annot_list(2).unwrap().is_empty());
    d.insert_blank(0, (100.0, 100.0)).unwrap();
    assert!(d.annot_list(1).unwrap().iter().any(|a| a.id == id));
    d.delete_pages(&[0]).unwrap();
    assert!(d.annot_list(0).unwrap().iter().any(|a| a.id == id));
    d.annot_move(&id, [60.0, 60.0, 40.0, 40.0]).unwrap();
    d.delete_pages(&[0]).unwrap();
    assert!(matches!(d.annot_update(&id, &red_rect([1.0, 1.0, 5.0, 5.0])), Err(CoreError::Invalid(_))), "gone with its page");
}

#[test]
fn import_pages_appends_other_document() {
    let mut d = open("three-pages.pdf");
    assert_eq!(d.import_pages(fixture("rotated.pdf"), None, 3).unwrap(), 1);
    assert_order(&d, &["Page 1 alpha", "Page 2 alpha", "Page 3 alpha", ""]);
    assert_close(d.page_size(3).unwrap(), (792.0, 612.0)); // rotated.pdf's page, /Rotate 90
    assert_eq!(d.import_pages(fixture("three-pages.pdf"), None, 0).unwrap(), 3);
    assert_eq!(d.page_count(), 7);
    assert!(d.page_text(0).unwrap().contains("Page 1 alpha"));
    assert_eq!(d.import_pages(fixture("corrupt.pdf"), None, 0).unwrap_err().code(), "corrupt");
    assert_eq!(d.page_count(), 7);
}

#[test]
fn import_encrypted_needs_password() {
    let mut d = open("three-pages.pdf");
    assert_eq!(d.import_pages(fixture("encrypted.pdf"), None, 3).unwrap_err().code(), "password_required");
    assert_eq!(d.import_pages(fixture("encrypted.pdf"), Some("nope"), 3).unwrap_err().code(), "wrong_password");
    assert_eq!(d.page_count(), 3);
    assert_eq!(d.import_pages(fixture("encrypted.pdf"), Some("secret"), 3).unwrap(), 3);
    assert_eq!(d.page_count(), 6);
}

#[test]
fn import_too_large_is_refused() {
    let mut d = open("three-pages.pdf");
    let size = d.save().unwrap().len();
    let big = vec![0u8; MAX_BYTES - size + 1];
    assert_eq!(d.import_pages(big, None, 0).unwrap_err().code(), "too_large");
    assert_eq!(d.page_count(), 3);
}

#[test]
fn extract_pages_makes_new_pdf() {
    let d = open("three-pages.pdf");
    let out = open_bytes(d.extract_pages(&[2, 0]).unwrap());
    assert_order(&out, &["Page 3 alpha", "Page 1 alpha"]);
    assert_eq!(d.page_count(), 3);
    assert!(matches!(d.extract_pages(&[]), Err(CoreError::Invalid(_))));
    assert!(matches!(d.extract_pages(&[3]), Err(CoreError::PageOutOfRange(3))));
}

#[test]
fn restore_snapshot_keeps_annotation_ids() {
    let mut d = open("three-pages.pdf");
    let id = d.annot_create(1, &red_rect([50.0, 50.0, 40.0, 40.0]), None).unwrap();
    let snap = d.snapshot().unwrap();
    d.delete_pages(&[0]).unwrap();
    assert!(d.annot_list(0).unwrap().iter().any(|a| a.id == id));
    let later = d.annot_create(0, &red_rect([5.0, 5.0, 10.0, 10.0]), None).unwrap();
    d.restore(&snap).unwrap();
    assert_eq!(d.page_count(), 3);
    assert_order(&d, &["Page 1 alpha", "Page 2 alpha", "Page 3 alpha"]);
    let a = d.annot_list(1).unwrap().into_iter().find(|a| a.id == id).expect("same id on page 1");
    assert!(a.own);
    let mut blue = a.data.unwrap();
    blue.color = "#2050e0".into();
    d.annot_update(&id, &blue).unwrap();
    let fresh = d.annot_create(0, &red_rect([5.0, 5.0, 10.0, 10.0]), None).unwrap();
    assert!(fresh != id && fresh != later, "ids handed out after the snapshot are never reused");
    // restoring the same snapshot twice works (redo / undo again)
    d.restore(&snap).unwrap();
    assert!(d.annot_list(0).unwrap().is_empty());
}

#[test]
fn restore_encrypted_doc() {
    let mut d = open_pw("encrypted.pdf", "secret");
    let snap = d.snapshot().unwrap();
    d.delete_pages(&[0]).unwrap();
    d.restore(&snap).unwrap();
    assert_eq!(d.page_count(), 3);
    let saved = d.save().unwrap();
    assert_eq!(Document::open(pdfium(), saved.clone(), None).unwrap_err().code(), "password_required");
    assert_eq!(Document::open(pdfium(), saved, Some("secret")).unwrap().page_count(), 3);
}

#[test]
fn import_form_document_then_save_and_render() {
    let mut d = open("three-pages.pdf");
    d.import_pages(fixture("form.pdf"), None, 3).unwrap();
    let _ = d.render(3, 0.5).unwrap();
    let _ = d.annot_list(3).unwrap();
    let saved = d.save().unwrap();
    assert_eq!(open_bytes(saved).page_count(), 4);
    let mut f = open("form.pdf");
    f.import_pages(fixture("form.pdf"), None, 1).unwrap();
    let _ = f.render(1, 0.5).unwrap();
    let _ = f.snapshot().unwrap();
}

/// Bounding box [w, h] of dark pixels inside `r`.
fn ink_box(img: &Rendered, r: Rect, pred: impl Fn([u8; 3]) -> bool) -> (u32, u32) {
    let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
    for y in r[1] as u32..(r[1] + r[3]) as u32 {
        for x in r[0] as u32..(r[0] + r[2]) as u32 {
            let i = ((y * img.width + x) * 4) as usize;
            if pred([img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]]) {
                (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
            }
        }
    }
    if x1 < x0 { (0, 0) } else { (x1 - x0 + 1, y1 - y0 + 1) }
}

#[test]
fn restyle_rotated_text_box_and_image_keeps_orientation() {
    let mut d = open("three-pages.pdf");
    let text = AnnotData {
        rect: Some([100.0, 300.0, 300.0, 30.0]),
        text: Some("Hello rotated world".into()),
        font_size: Some(18.0),
        color: "#e5484d".into(),
        ..AnnotData::new(AnnotKind::Text)
    };
    let tid = d.annot_create(0, &text, None).unwrap();
    d.rotate_pages(&[0], 1).unwrap();
    let whole = [0.0, 0.0, 792.0, 612.0];
    let before = ink_box(&d.render(0, 1.0).unwrap(), whole, reddish);
    assert!(before.1 > before.0 * 3, "text runs top-to-bottom after the turn: {before:?}");
    let mut data = d.annot_list(0).unwrap().into_iter().find(|a| a.id == tid).unwrap().data.unwrap();
    data.color = "#2050e0".into();
    d.annot_update(&tid, &data).unwrap();
    let after = ink_box(&d.render(0, 1.0).unwrap(), whole, bluish);
    assert!((after.0 as i32 - before.0 as i32).abs() <= 3 && (after.1 as i32 - before.1 as i32).abs() <= 6, "restyle keeps the turned text: {before:?} vs {after:?}");
}

#[test]
fn page_sizes_match_loaded_pages_including_rotation() {
    for f in ["mixed-sizes.pdf", "rotated.pdf", "rotated-lines.pdf", "three-pages.pdf"] {
        let mut d = open(f);
        d.rotate_pages(&[0], 1).unwrap();
        let fast = d.page_sizes().unwrap();
        let slow: Vec<(f32, f32)> = (0..d.page_count()).map(|i| d.page_size(i).unwrap()).collect();
        assert_eq!(fast.len(), slow.len());
        for (a, b) in fast.iter().zip(&slow) {
            assert_close(*a, *b);
        }
    }
}
