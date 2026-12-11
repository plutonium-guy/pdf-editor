mod common;
use common::*;

fn dark(img: &pdf_core::Rendered, x0: u32, x1: u32, y0: u32, y1: u32) -> usize {
    let mut n = 0;
    for y in y0..y1.min(img.height) {
        for x in x0..x1.min(img.width) {
            let i = ((y * img.width + x) * 4) as usize;
            if (img.rgba[i] as u32 + img.rgba[i + 1] as u32 + img.rgba[i + 2] as u32) < 300 {
                n += 1;
            }
        }
    }
    n
}

#[test]
fn crop_pages_by_margins() {
    let mut d = open("three-pages.pdf");
    d.crop_pages(&[0], [72.0, 72.0, 72.0, 72.0]).unwrap();
    assert_close(d.page_size(0).unwrap(), (468.0, 648.0));
    assert_close(d.page_size(1).unwrap(), (612.0, 792.0));
    let mut r = open_bytes(d.save().unwrap());
    assert_close(r.page_size(0).unwrap(), (468.0, 648.0));
    assert!(r.page_sizes().is_ok());
}

#[test]
fn flip_horizontally_mirrors_the_page() {
    let mut d = open("three-pages.pdf");
    let before = d.render(0, 1.0).unwrap();
    assert!(dark(&before, 60, 230, 60, 100) > 100 && dark(&before, 400, 560, 60, 100) == 0);
    d.flip_pages(&[0], true).unwrap();
    let after = d.render(0, 1.0).unwrap();
    assert!(dark(&after, 60, 230, 60, 100) == 0, "left side now empty");
    assert!(dark(&after, 380, 560, 60, 100) > 100, "text mirrored to the right");
}

#[test]
fn resize_pages_scales_content_to_fit() {
    let mut d = open("three-pages.pdf");
    d.resize_pages(&[0], (595.0, 842.0)).unwrap();
    assert_close(d.page_size(0).unwrap(), (595.0, 842.0));
    assert!(d.page_text(0).unwrap().contains("Page 1 alpha"));
    let img = d.render(0, 1.0).unwrap();
    assert!(dark(&img, 0, 595, 0, 200) > 100, "content still on the page");
}

#[test]
fn n_up_four_per_sheet() {
    let d = open("three-pages.pdf");
    let out = open_bytes(d.n_up(2, 2, (612.0, 792.0)).unwrap());
    assert_eq!(out.page_count(), 1);
    let t = out.page_text(0).unwrap();
    assert!(t.contains("Page 1 alpha") && t.contains("Page 3 alpha"), "{t:?}");
}

#[test]
fn split_pages_in_half() {
    let mut d = open("mixed-sizes.pdf"); // page 2 is 1190.55 × 841.89 (A3 landscape)
    d.split_pages_in_half(&[1]).unwrap();
    assert_eq!(d.page_count(), 4);
    assert_close(d.page_size(1).unwrap(), (595.275, 841.89));
    assert_close(d.page_size(2).unwrap(), (595.275, 841.89));
    assert!(d.page_text(1).unwrap().contains("Size 2"), "left half keeps the text");
}

#[test]
fn remove_annotations_by_kind() {
    let mut d = open("annotated.pdf");
    assert_eq!(d.remove_annotations(Some(&[pdf_core::AnnotKind::Note])).unwrap(), 1);
    assert_eq!(d.annot_list(0).unwrap().len(), 1);
    assert_eq!(d.remove_annotations(None).unwrap(), 1);
    assert!(d.annot_list(0).unwrap().is_empty());
}

fn annot_rects(d: &mut pdf_core::Document) -> Vec<[f32; 4]> {
    d.annot_list(0).unwrap().into_iter().map(|a| a.rect).collect()
}

#[test]
fn resize_moves_annotations_with_the_content() {
    let mut d = open("annotated.pdf");
    assert_close(d.page_size(0).unwrap(), (612.0, 792.0));
    let before = annot_rects(&mut d);
    d.resize_pages(&[0], (306.0, 396.0)).unwrap();
    let after = annot_rects(&mut d);
    assert_eq!(before.len(), after.len());
    for (b, a) in before.iter().zip(&after) {
        for k in 0..4 {
            assert!((b[k] / 2.0 - a[k]).abs() < 1.0, "{b:?} -> {a:?}");
        }
    }
}

#[test]
fn flip_mirrors_annotations() {
    let mut d = open("annotated.pdf");
    let before = annot_rects(&mut d);
    d.flip_pages(&[0], true).unwrap();
    let after = annot_rects(&mut d);
    for (b, a) in before.iter().zip(&after) {
        assert!((612.0 - (b[0] + b[2]) - a[0]).abs() < 1.0 && (b[1] - a[1]).abs() < 1.0, "{b:?} -> {a:?}");
    }
}
