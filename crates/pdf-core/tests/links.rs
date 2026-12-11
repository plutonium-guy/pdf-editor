mod common;
use common::*;
use pdf_core::LinkTarget;

#[test]
fn lists_existing_uri_and_page_links() {
    let mut d = open("links.pdf");
    let l = d.links(0).unwrap();
    assert_eq!(l.len(), 2, "{l:?}");
    assert_eq!(l[0].target, LinkTarget::Uri("https://example.com/".into()));
    assert_eq!(l[1].target, LinkTarget::Page(1));
    let [x, y, w, h] = l[0].rect;
    assert!((x - 72.0).abs() < 1.0 && (y - 74.0).abs() < 1.0 && (w - 168.0).abs() < 1.0 && (h - 23.0).abs() < 1.0, "{:?}", l[0].rect);
    assert!(d.annot_list(0).unwrap().is_empty(), "links aren't listed as annotations");
}

#[test]
fn link_round_trips_uri() {
    let mut d = open("three-pages.pdf");
    let a = d.link_create(0, [72.0, 300.0, 100.0, 20.0], &LinkTarget::Uri("https://example.org/x".into())).unwrap();
    let b = d.link_create(0, [72.0, 340.0, 100.0, 20.0], &LinkTarget::Uri("mailto:a@b.c".into())).unwrap();
    assert_ne!(a, b);
    let mut r = open_bytes(d.save().unwrap());
    let l = r.links(0).unwrap();
    assert_eq!(l.iter().map(|x| x.target.clone()).collect::<Vec<_>>(), vec![LinkTarget::Uri("https://example.org/x".into()), LinkTarget::Uri("mailto:a@b.c".into())]);
    assert!((l[0].rect[1] - 300.0).abs() < 1.0);
}

#[test]
fn link_update_and_delete_undo() {
    let mut d = open("links.pdf");
    let id = d.links(0).unwrap()[0].id.clone();
    d.link_update(&id, &LinkTarget::Uri("tel:+15551234".into())).unwrap();
    assert_eq!(d.links(0).unwrap()[0].target, LinkTarget::Uri("tel:+15551234".into()));
    d.link_delete(&id).unwrap();
    assert_eq!(d.links(0).unwrap().len(), 1);
    d.link_restore(&id).unwrap();
    assert_eq!(d.links(0).unwrap().len(), 2);
    d.link_delete(&id).unwrap();
    d.purge_hidden().unwrap();
    let mut r = open_bytes(d.save().unwrap());
    assert_eq!(r.links(0).unwrap().len(), 1);
}

#[test]
fn page_link_retargeted_to_uri() {
    let mut d = open("links.pdf");
    let id = d.links(0).unwrap()[1].id.clone();
    d.link_update(&id, &LinkTarget::Uri("https://example.net/".into())).unwrap();
    let mut r = open_bytes(d.save().unwrap());
    assert_eq!(r.links(0).unwrap()[1].target, LinkTarget::Uri("https://example.net/".into()));
}

#[test]
fn page_target_is_not_writable_yet() {
    let mut d = open("three-pages.pdf");
    assert_eq!(d.link_create(0, [1.0, 1.0, 10.0, 10.0], &LinkTarget::Page(2)).unwrap_err().code(), "invalid");
}
