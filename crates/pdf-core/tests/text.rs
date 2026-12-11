mod common;
use common::*;

#[test]
fn search_finds_all_pages() {
    let h = open("three-pages.pdf").search("alpha", false).unwrap();
    assert_eq!(h.iter().map(|h| h.page).collect::<Vec<_>>(), vec![0, 1, 2]);
}

#[test]
fn search_case_insensitive_default() {
    assert_eq!(open("three-pages.pdf").search("ALPHA", false).unwrap().len(), 3);
}

#[test]
fn search_case_sensitive() {
    assert!(open("three-pages.pdf").search("ALPHA", true).unwrap().is_empty());
}

#[test]
fn search_rect_inside_page_top_left_origin() {
    let d = open("three-pages.pdf");
    let r = d.search("SECRET-TOKEN-42", false).unwrap()[0].rects[0];
    let (w, h) = d.page_size(1).unwrap();
    assert!(r[0] >= 0.0 && r[1] >= 0.0 && r[0] + r[2] <= w && r[1] + r[3] <= h && r[2] > 0.0, "{r:?}");
    // drawn at baseline y=600 from bottom → top-left y ≈ 792-600-18 = 174
    assert!((r[1] - 174.0).abs() < 12.0, "{r:?}");
    assert!((r[0] - 72.0).abs() < 4.0, "{r:?}");
}

#[test]
fn search_rotated_page_rect_in_display_space() {
    let d = open("rotated.pdf");
    let r = d.search("Rotated", false).unwrap()[0].rects[0];
    let (w, h) = d.page_size(0).unwrap();
    assert!(r[0] >= 0.0 && r[1] >= 0.0 && r[0] + r[2] <= w + 0.5 && r[1] + r[3] <= h + 0.5, "{r:?}");
    assert!(r[3] > r[2], "text rotated 90° should be taller than wide: {r:?}");
}

#[test]
fn search_empty_query_returns_nothing() {
    assert!(open("three-pages.pdf").search("", false).unwrap().is_empty());
}

#[test]
fn page_text_contains_content() {
    assert!(open("three-pages.pdf").page_text(1).unwrap().contains("SECRET-TOKEN-42"));
}

#[test]
fn outline_nested() {
    let o = open("outline.pdf").outline();
    assert_eq!(o.len(), 2);
    assert_eq!(o[0].title, "Intro");
    assert_eq!(o[0].page, Some(0));
    assert_eq!(o[1].children[0].title, "Detail");
    assert_eq!(o[1].children[0].page, Some(2));
}

#[test]
fn outline_absent_is_empty() {
    assert!(open("three-pages.pdf").outline().is_empty());
}

#[test]
fn search_limited_stops_at_limit() {
    let r = open("big.pdf").search_limited("Big page", false, 100).unwrap();
    assert_eq!(r.hits.len(), 100);
    assert!(r.truncated);
    assert_eq!(r.hits[99].page, 99);
}

#[test]
fn search_limited_not_truncated_when_under_limit() {
    let r = open("three-pages.pdf").search_limited("alpha", false, 100).unwrap();
    assert_eq!(r.hits.len(), 3);
    assert!(!r.truncated);
}

#[test]
fn page_text_on_rotated_page() {
    let d = open("rotated-lines.pdf");
    let t = d.page_text(0).unwrap();
    assert!(t.contains("First secret line") && t.contains("Second secret line"), "{t:?}");
}
