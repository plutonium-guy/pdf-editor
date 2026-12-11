mod common;
use common::*;
use pdf_core::{ExtractedImage, StampItem, StampPosition, StampStyle};

fn colourful(img: &pdf_core::Rendered) -> usize {
    img.rgba.chunks(4).filter(|p| {
        let (r, g, b) = (p[0] as i32, p[1] as i32, p[2] as i32);
        (r - g).abs().max((g - b).abs()).max((r - b).abs()) > 12
    }).count()
}

#[test]
fn extract_images_from_scan() {
    let d = open("scan.pdf");
    let imgs = d.page_images(0).unwrap();
    assert_eq!(imgs.len(), 1);
    match &imgs[0] {
        ExtractedImage::Rgba { width, height, rgba } => {
            assert_eq!((*width, *height), (120, 80));
            assert_eq!(rgba.len(), 120 * 80 * 4);
            assert!(rgba.chunks(4).any(|p| p[2] > 150 && p[0] < 80), "blue pixels kept");
        }
        other => panic!("expected decoded pixels for a Flate image, got {other:?}"),
    }
    assert!(open("three-pages.pdf").page_images(0).unwrap().is_empty());
}

#[test]
fn grayscale_has_no_colour_pixels() {
    let mut d = open("scan.pdf");
    let style = StampStyle { position: StampPosition::TopLeft, size: 24.0, color: "#e5484d".into(), opacity: 1.0, rotation: 0.0, margin: 36.0, font_family: None, bold: true };
    d.stamp_text(&[StampItem { page: 0, text: "RED".into() }], &style).unwrap();
    assert!(colourful(&d.render(0, 1.0).unwrap()) > 1000);
    d.grayscale(&[0], false).unwrap();
    assert_eq!(colourful(&d.render(0, 1.0).unwrap()), 0);
    assert!(d.page_text(0).unwrap().contains("RED"), "vector mode keeps text");
    let mut r = open_bytes(d.save().unwrap());
    assert_eq!(colourful(&r.render(0, 1.0).unwrap()), 0);
    assert!(r.page_sizes().is_ok());
}

#[test]
fn grayscale_rasterized_covers_annotations() {
    let mut d = open("annotated.pdf");
    d.grayscale(&[0], true).unwrap();
    assert_eq!(colourful(&d.render(0, 1.0).unwrap()), 0);
    assert!(d.annot_list(0).unwrap().is_empty());
}

#[test]
fn grayscale_never_moves_text() {
    let mut d = open("real-text.pdf");
    let before: Vec<_> = d.text_objects(0).unwrap().into_iter().map(|o| (o.index, o.rect)).collect();
    let skipped = d.grayscale(&[0], false).unwrap();
    assert_eq!(skipped, vec![0], "a page whose text would move is left alone and reported");
    let mut r = open_bytes(d.save().unwrap());
    let after: Vec<_> = r.text_objects(0).unwrap().into_iter().map(|o| (o.index, o.rect)).collect();
    for ((i, a), (_, b)) in before.iter().zip(&after) {
        assert!(a.iter().zip(b).all(|(x, y)| (x - y).abs() < 0.6), "object {i} moved: {a:?} -> {b:?}");
    }
    assert!(open("scan.pdf").grayscale(&[0], false).unwrap().is_empty());
}
