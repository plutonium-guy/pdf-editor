mod common;
use common::*;
use pdf_core::{AnnotData, AnnotKind};

fn red(r: [f32; 4]) -> AnnotData {
    AnnotData { rect: Some(r), color: "#e5484d".into(), ..AnnotData::new(AnnotKind::Rect) }
}

#[test]
fn replace_bytes_keeps_annotation_ids() {
    let mut d = open("annotated.pdf");
    let before: Vec<String> = d.annot_list(0).unwrap().into_iter().map(|a| a.id).collect();
    let own = d.annot_create(0, &red([300.0, 300.0, 50.0, 50.0]), None).unwrap();
    let bytes = d.export_bytes().unwrap();
    d.replace_bytes(bytes).unwrap();
    let after: Vec<String> = d.annot_list(0).unwrap().into_iter().map(|a| a.id).collect();
    assert_eq!(after, [before.clone(), vec![own.clone()]].concat());
    // still restylable: own data survives
    let mut data = d.annot_list(0).unwrap().into_iter().find(|a| a.id == own).unwrap().data.unwrap();
    data.color = "#2050e0".into();
    d.annot_update(&own, &data).unwrap();
    d.annot_delete(&before[0]).unwrap();
}

#[test]
fn replace_bytes_appends_slots_for_new_annotations() {
    let mut d = open("annotated.pdf");
    let before: Vec<String> = d.annot_list(0).unwrap().into_iter().map(|a| a.id).collect();
    // the same document with one more annotation, written by "another tool"
    let mut other = open("annotated.pdf");
    other.annot_create(0, &red([10.0, 10.0, 20.0, 20.0]), None).unwrap();
    d.replace_bytes(other.save().unwrap()).unwrap();
    let after = d.annot_list(0).unwrap();
    assert_eq!(after.len(), before.len() + 1);
    assert_eq!(after[..before.len()].iter().map(|a| a.id.clone()).collect::<Vec<_>>(), before);
    assert!(!before.contains(&after[before.len()].id), "new annotation gets a fresh id");
}

#[test]
fn replace_bytes_with_fewer_annotations_resets_that_page() {
    let mut d = open("annotated.pdf");
    let before: Vec<String> = d.annot_list(0).unwrap().into_iter().map(|a| a.id).collect();
    d.replace_bytes(fixture("three-pages.pdf")).unwrap();
    assert!(d.annot_list(0).unwrap().is_empty());
    assert!(d.annot_delete(&before[0]).is_err());
}

#[test]
fn encrypted_doc_export_replace() {
    let mut d = open_pw("encrypted.pdf", "secret");
    let b = d.export_bytes().unwrap();
    d.replace_bytes(b).unwrap();
    assert_eq!(d.page_count(), 3);
    assert_eq!(pdf_core::Document::open(pdfium(), d.save().unwrap(), None).unwrap_err().code(), "password_required");
}

#[test]
fn display_to_pdf_matches_page_space() {
    let d = open("three-pages.pdf");
    let r = d.display_to_pdf(0, [72.0, 92.0, 100.0, 20.0]).unwrap();
    assert!((r[0] - 72.0).abs() < 0.5 && (r[1] - 680.0).abs() < 0.5 && (r[2] - 100.0).abs() < 0.5 && (r[3] - 20.0).abs() < 0.5, "{r:?}");
    let d = open("rotated.pdf");
    // /Rotate 90: display (x, y) = (pdf y, pdf x)
    let r = d.display_to_pdf(0, [700.0, 72.0, 20.0, 100.0]).unwrap();
    assert!((r[0] - 72.0).abs() < 0.5 && (r[1] - 700.0).abs() < 0.5 && (r[2] - 100.0).abs() < 0.5 && (r[3] - 20.0).abs() < 0.5, "{r:?}");
}

#[test]
fn ids_follow_their_annotations_by_type_and_position() {
    let mut d = open("annotated.pdf");
    let before: Vec<String> = d.annot_list(0).unwrap().into_iter().map(|a| a.id).collect();
    let b = d.export_bytes().unwrap();
    d.replace_bytes_reset(b, &[0]).unwrap();
    let after: Vec<String> = d.annot_list(0).unwrap().into_iter().map(|a| a.id).collect();
    assert_eq!(after, before, "same annotations, same ids");
}

#[test]
fn replace_bytes_after_a_removal_keeps_pending_deletes_and_own_annotations() {
    let mut d = open("annotated.pdf");
    let list = d.annot_list(0).unwrap();
    let check = list.iter().find(|a| a.contents.as_deref() == Some("Check this")).unwrap().id.clone();
    let note = list.iter().find(|a| a.contents.as_deref() == Some("A note")).unwrap().id.clone();
    d.annot_delete(&check).unwrap(); // pending: hidden until save
    let own = d.annot_create(0, &red([300.0, 300.0, 50.0, 50.0]), None).unwrap();
    // "another tool" removes the note for real
    let mut other = open_bytes(d.export_bytes().unwrap());
    let n = other.annot_list(0).unwrap().into_iter().find(|a| a.contents.as_deref() == Some("A note")).unwrap().id;
    other.annot_delete(&n).unwrap();
    other.purge_hidden().unwrap();
    d.replace_bytes(other.save().unwrap()).unwrap();
    let after = d.annot_list(0).unwrap();
    assert!(after.iter().all(|a| a.id != note), "the removed note is gone");
    let mine = after.iter().find(|a| a.id == own).expect("own annotation keeps its id");
    assert!(mine.own, "and stays restylable");
    assert_eq!(d.purge_hidden().unwrap(), vec![check.clone()], "the pending delete still purges at save");
}

#[test]
fn replace_with_password_and_undo_through_snapshots() {
    // "protect": swap in encrypted bytes with their password
    let mut d = open("three-pages.pdf");
    let before = d.snapshot().unwrap();
    d.replace_bytes_with_password(fixture("encrypted.pdf"), Some("secret".into())).unwrap();
    assert!(d.was_encrypted());
    let saved = d.save().unwrap();
    assert_eq!(pdf_core::Document::open(pdfium(), saved, None).unwrap_err().code(), "password_required");
    // undo of the protect: back to the open document
    d.restore(&before).unwrap();
    assert!(!d.was_encrypted());
    // "unlock" then undo it: the encrypted state needs its password back
    let mut e = open_pw("encrypted.pdf", "secret");
    let locked = e.snapshot().unwrap();
    e.replace_bytes_with_password(fixture("three-pages.pdf"), None).unwrap();
    assert!(!e.was_encrypted());
    e.restore(&locked).unwrap();
    assert!(e.was_encrypted());
    assert_eq!(e.page_count(), 3);
}
