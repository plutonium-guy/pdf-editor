#![allow(dead_code)]
//! Shared helpers for native tests: binds the pinned native PDFium from vendor/.

use pdf_core::{CoreError, Document};
use pdfium_render::prelude::*;
use std::path::PathBuf;
use std::sync::OnceLock;

pub fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub fn pdfium() -> &'static Pdfium {
    static P: OnceLock<Pdfium> = OnceLock::new();
    P.get_or_init(|| {
        let lib = root().join("vendor/pdfium-native/lib/libpdfium.dylib");
        Pdfium::new(Pdfium::bind_to_library(&lib).expect("run `npm run fetch:pdfium` first"))
    })
}

pub fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(root().join("tests/fixtures").join(name)).expect("run `npm run fixtures` first")
}

pub fn open(name: &str) -> Document<'static> {
    open_bytes(fixture(name))
}
pub fn open_bytes(bytes: Vec<u8>) -> Document<'static> {
    Document::open(pdfium(), bytes, None).expect("open")
}
pub fn open_pw(name: &str, pw: &str) -> Document<'static> {
    Document::open(pdfium(), fixture(name), Some(pw)).expect("open")
}
pub fn open_err(name: &str) -> CoreError {
    open_bytes_err(fixture(name))
}
pub fn open_bytes_err(bytes: Vec<u8>) -> CoreError {
    Document::open(pdfium(), bytes, None).err().expect("expected error")
}
pub fn open_pw_err(name: &str, pw: &str) -> CoreError {
    Document::open(pdfium(), fixture(name), Some(pw)).err().expect("expected error")
}

pub fn assert_close(got: (f32, f32), want: (f32, f32)) {
    assert!(
        (got.0 - want.0).abs() < 0.5 && (got.1 - want.1).abs() < 0.5,
        "got {got:?}, want {want:?}"
    );
}
