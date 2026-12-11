mod common;
use common::*;

fn hit(d: &pdf_core::Document, q: &str) -> [f32; 4] {
    d.search(q, false).unwrap()[0].rects[0]
}
fn mid_y(r: [f32; 4]) -> f32 {
    r[1] + r[3] / 2.0
}

#[test]
fn selects_single_word_line() {
    let d = open("three-pages.pdf");
    let h = hit(&d, "Page 1 alpha");
    let r = d.text_rects_between(0, [h[0] + 1.0, mid_y(h)], [h[0] + h[2] - 1.0, mid_y(h)]).unwrap();
    assert_eq!(r.len(), 1, "{r:?}");
    assert!((r[0][2] - h[2]).abs() <= 6.0, "{r:?} vs {h:?}");
    assert!((r[0][0] - h[0]).abs() <= 3.0);
}

#[test]
fn reverse_drag_same_result() {
    let d = open("three-pages.pdf");
    let h = hit(&d, "Page 1 alpha");
    let (a, b) = ([h[0] + 1.0, mid_y(h)], [h[0] + h[2] - 1.0, mid_y(h)]);
    assert_eq!(d.text_rects_between(0, a, b).unwrap(), d.text_rects_between(0, b, a).unwrap());
}

#[test]
fn partial_selection_is_narrower() {
    let d = open("three-pages.pdf");
    let h = hit(&d, "Page 1 alpha");
    let w = hit(&d, "Page");
    let r = d.text_rects_between(0, [w[0] + 1.0, mid_y(w)], [w[0] + w[2] - 1.0, mid_y(w)]).unwrap();
    assert_eq!(r.len(), 1);
    assert!(r[0][2] < h[2] / 2.0, "{r:?}");
}

#[test]
fn multi_line_gives_rect_per_line() {
    let d = open("three-pages.pdf");
    let a = hit(&d, "Page 2 alpha");
    let b = d.search("SECRET-TOKEN-42", false).unwrap()[0].rects[0];
    let r = d.text_rects_between(1, [a[0] + 1.0, mid_y(a)], [b[0] + b[2] - 1.0, mid_y(b)]).unwrap();
    assert_eq!(r.len(), 2, "{r:?}");
    assert!(r[0][1] < r[1][1]);
}

#[test]
fn far_from_text_returns_empty() {
    let d = open("three-pages.pdf");
    assert!(d.text_rects_between(0, [300.0, 500.0], [400.0, 600.0]).unwrap().is_empty());
    assert!(d.text_rects_between(0, [-5.0, -5.0], [1000.0, 1000.0]).unwrap().is_empty());
}

#[test]
fn rotated_page_rects_in_display_space() {
    let d = open("rotated.pdf");
    let h = d.search("Rotated page", false).unwrap()[0].rects[0];
    assert!(h[3] > h[2], "search rect is vertical on a /Rotate 90 page: {h:?}");
    let cx = h[0] + h[2] / 2.0;
    let r = d.text_rects_between(0, [cx, h[1] + 1.0], [cx, h[1] + h[3] - 1.0]).unwrap();
    assert_eq!(r.len(), 1, "{r:?}");
    assert!(r[0][3] > r[0][2], "{r:?}");
}

#[test]
fn bad_page_errors() {
    let d = open("three-pages.pdf");
    assert_eq!(d.text_rects_between(7, [0.0, 0.0], [1.0, 1.0]).unwrap_err().code(), "page_out_of_range");
}
