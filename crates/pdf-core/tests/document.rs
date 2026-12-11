mod common;
use common::*;
use pdf_core::MAX_BYTES;

#[test]
fn open_reports_page_count() {
    assert_eq!(open("three-pages.pdf").page_count(), 3);
}

#[test]
fn open_corrupt_returns_corrupt() {
    assert_eq!(open_err("corrupt.pdf").code(), "corrupt");
}

#[test]
fn open_non_pdf_returns_corrupt() {
    assert_eq!(open_bytes_err(b"\x89PNG\r\n\x1a\n not a pdf".to_vec()).code(), "corrupt");
}

#[test]
fn open_too_large_rejected_before_parsing() {
    assert_eq!(open_bytes_err(vec![0; MAX_BYTES + 1]).code(), "too_large");
}

#[test]
fn open_encrypted_without_password() {
    assert_eq!(open_err("encrypted.pdf").code(), "password_required");
}

#[test]
fn open_encrypted_wrong_password() {
    assert_eq!(open_pw_err("encrypted.pdf", "nope").code(), "wrong_password");
}

#[test]
fn open_encrypted_right_password() {
    let d = open_pw("encrypted.pdf", "secret");
    assert_eq!(d.page_count(), 3);
    assert!(d.was_encrypted());
}

#[test]
fn unencrypted_reports_not_encrypted() {
    assert!(!open("three-pages.pdf").was_encrypted());
}

#[test]
fn page_size_mixed() {
    let d = open("mixed-sizes.pdf");
    assert_close(d.page_size(0).unwrap(), (612.0, 792.0));
    assert_close(d.page_size(1).unwrap(), (1190.55, 841.89));
    assert_close(d.page_size(2).unwrap(), (200.0, 600.0));
}

#[test]
fn page_size_respects_rotation() {
    assert_close(open("rotated.pdf").page_size(0).unwrap(), (792.0, 612.0));
}

#[test]
fn page_out_of_range() {
    assert_eq!(open("three-pages.pdf").page_size(3).unwrap_err().code(), "page_out_of_range");
}

#[test]
fn render_dimensions_follow_scale() {
    let r = open("three-pages.pdf").render(0, 2.0).unwrap();
    assert_eq!((r.width, r.height), (1224, 1584));
    assert_eq!(r.rgba.len(), 1224 * 1584 * 4);
    assert!(r.rgba.chunks(4).any(|p| p[0] < 128), "expected some dark text pixels");
    assert!(r.rgba.chunks(4).all(|p| p[3] == 255), "expected opaque output");
}

#[test]
fn render_rotated_is_landscape() {
    let r = open("rotated.pdf").render(0, 1.0).unwrap();
    assert_eq!((r.width, r.height), (792, 612));
}

#[test]
fn render_out_of_range() {
    assert_eq!(open("three-pages.pdf").render(9, 1.0).unwrap_err().code(), "page_out_of_range");
}

#[test]
fn save_round_trips() {
    let bytes = open("three-pages.pdf").save().unwrap();
    assert!(bytes.starts_with(b"%PDF"));
    assert_eq!(open_bytes(bytes).page_count(), 3);
}

#[test]
fn encrypted_save_keeps_password() {
    let bytes = open_pw("encrypted.pdf", "secret").save().unwrap();
    assert_eq!(open_bytes_err(bytes.clone()).code(), "password_required");
    let d = pdf_core::Document::open(pdfium(), bytes, Some("secret")).unwrap();
    assert_eq!(d.page_count(), 3);
}

#[test]
fn encrypted_redacted_save_keeps_password_and_redaction() {
    let mut d = open_pw("encrypted.pdf", "secret");
    let r = d.search("SECRET-TOKEN-42", false).unwrap()[0].rects.clone();
    d.redact_rasterize(1, &r).unwrap();
    let bytes = d.save().unwrap();
    assert_eq!(open_bytes_err(bytes.clone()).code(), "password_required");
    let d2 = pdf_core::Document::open(pdfium(), bytes, Some("secret")).unwrap();
    assert!(!d2.page_text(1).unwrap().contains("SECRET"));
}
