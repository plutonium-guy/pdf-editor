//! wasm-bindgen surface used by the engine worker. Errors are thrown as `JsError` with
//! message `"{code}: {text}"`; the worker splits off the code.

use crate::{AnnotData, CoreError, Document, ImageData, Snapshot};
use std::collections::HashMap;
use serde::Serialize;
use pdfium_render::prelude::*;
use std::sync::OnceLock;
use wasm_bindgen::prelude::*;

static PDFIUM: OnceLock<Pdfium> = OnceLock::new();

fn pdfium() -> &'static Pdfium {
    PDFIUM.get_or_init(Pdfium::default)
}

fn js(e: CoreError) -> JsError {
    JsError::new(&format!("{}: {}", e.code(), e))
}

fn to_js<T: Serialize>(v: &T) -> Result<JsValue, JsError> {
    Ok(v.serialize(&serde_wasm_bindgen::Serializer::json_compatible())?)
}

/// `AnnotData` from JS, with the image (if any) passed as separate raw RGBA bytes.
fn annot_data(data: JsValue, image: Option<Vec<u8>>, image_w: u32, image_h: u32) -> Result<AnnotData, JsError> {
    let mut d: AnnotData =
        serde_wasm_bindgen::from_value(data).map_err(|e| js(CoreError::Invalid(format!("bad annotation data: {e}"))))?;
    d.image = image.map(|rgba| ImageData { width: image_w, height: image_h, rgba });
    Ok(d)
}

#[wasm_bindgen]
pub struct RenderedPage {
    pub width: u32,
    pub height: u32,
    rgba: Vec<u8>,
}

#[wasm_bindgen]
impl RenderedPage {
    /// Moves the pixel buffer out (copied once into a JS Uint8Array).
    pub fn take_rgba(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.rgba)
    }
}

#[wasm_bindgen]
pub struct PdfDoc {
    doc: Document<'static>,
    /// Snapshot id maps; the bytes live in the worker (JS heap), not in WASM memory.
    snapshots: HashMap<u32, Snapshot>,
}

#[wasm_bindgen]
impl PdfDoc {
    pub fn open(bytes: Vec<u8>, password: Option<String>) -> Result<PdfDoc, JsError> {
        Ok(PdfDoc { doc: Document::open(pdfium(), bytes, password.as_deref()).map_err(js)?, snapshots: HashMap::new() })
    }

    pub fn page_count(&self) -> u32 {
        self.doc.page_count()
    }

    /// Flat `[w0, h0, w1, h1, ...]` in displayed points.
    pub fn page_sizes(&self) -> Result<Vec<f32>, JsError> {
        Ok(self.doc.page_sizes().map_err(js)?.into_iter().flat_map(|(w, h)| [w, h]).collect())
    }

    pub fn encrypted(&self) -> bool {
        self.doc.was_encrypted()
    }

    /// `content_only`: no annotations or form fields.
    pub fn render(&self, index: u32, scale: f32, content_only: bool) -> Result<RenderedPage, JsError> {
        let r = if content_only { self.doc.render_content(index, scale) } else { self.doc.render(index, scale) }.map_err(js)?;
        Ok(RenderedPage { width: r.width, height: r.height, rgba: r.rgba })
    }

    /// `{ hits: Hit[], truncated }` — Hit = `{ page, rects: [x, y, w, h][] }` in display points.
    pub fn search(&self, query: &str, case_sensitive: bool, limit: u32) -> Result<JsValue, JsError> {
        let r = self.doc.search_limited(query, case_sensitive, limit as usize).map_err(js)?;
        Ok(serde_wasm_bindgen::to_value(&r)?)
    }

    /// `OutlineItem[]` — `{ title, page: number | null, children }`.
    pub fn outline(&self) -> Result<JsValue, JsError> {
        Ok(serde_wasm_bindgen::to_value(&self.doc.outline())?)
    }

    pub fn page_text(&self, index: u32) -> Result<String, JsError> {
        self.doc.page_text(index).map_err(js)
    }

    /// `rects` is flat `[x, y, w, h, ...]` in display points.
    pub fn redact_rasterize(&mut self, index: u32, rects: Vec<f32>) -> Result<(), JsError> {
        let rects: Vec<[f32; 4]> = rects.chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect();
        self.doc.redact_rasterize(index, &rects).map_err(js)
    }

    /// `AnnotInfo[]` for visible annotations on the page.
    pub fn annot_list(&mut self, page: u32) -> Result<JsValue, JsError> {
        to_js(&self.doc.annot_list(page).map_err(js)?)
    }

    /// `AnnotInfo[]` for every page, in page order.
    pub fn annot_list_all(&mut self) -> Result<JsValue, JsError> {
        let mut all = Vec::new();
        for p in 0..self.doc.page_count() {
            all.extend(self.doc.annot_list(p).map_err(js)?);
        }
        to_js(&all)
    }

    pub fn annot_create(
        &mut self,
        page: u32,
        data: JsValue,
        id: Option<String>,
        image: Option<Vec<u8>>,
        image_w: u32,
        image_h: u32,
    ) -> Result<String, JsError> {
        let d = annot_data(data, image, image_w, image_h)?;
        self.doc.annot_create(page, &d, id.as_deref()).map_err(js)
    }

    pub fn annot_update(&mut self, id: &str, data: JsValue, image: Option<Vec<u8>>, image_w: u32, image_h: u32) -> Result<(), JsError> {
        let d = annot_data(data, image, image_w, image_h)?;
        self.doc.annot_update(id, &d).map_err(js)
    }

    pub fn annot_delete(&mut self, id: &str) -> Result<(), JsError> {
        self.doc.annot_delete(id).map_err(js)
    }

    pub fn annot_restore(&mut self, id: &str) -> Result<(), JsError> {
        self.doc.annot_restore(id).map_err(js)
    }

    /// `rect` is `[x, y, w, h]` in display points.
    pub fn annot_move(&mut self, id: &str, rect: Vec<f32>) -> Result<(), JsError> {
        let r: [f32; 4] = rect.try_into().map_err(|_| js(CoreError::Invalid("rect needs 4 numbers".into())))?;
        self.doc.annot_move(id, r).map_err(js)
    }

    pub fn annot_set_contents(&mut self, id: &str, text: &str) -> Result<(), JsError> {
        self.doc.annot_set_contents(id, text).map_err(js)
    }

    /// Ids of the deleted foreign annotations that were physically removed.
    pub fn purge_hidden(&mut self) -> Result<Vec<String>, JsError> {
        self.doc.purge_hidden().map_err(js)
    }

    /// Flat `[x, y, w, h, ...]`, one rect per selected text line.
    pub fn text_rects_between(&self, page: u32, fx: f32, fy: f32, tx: f32, ty: f32) -> Result<Vec<f32>, JsError> {
        let r = self.doc.text_rects_between(page, [fx, fy], [tx, ty]).map_err(js)?;
        Ok(r.into_iter().flatten().collect())
    }

    pub fn save(&self) -> Result<Vec<u8>, JsError> {
        self.doc.save().map_err(js)
    }

    pub fn save_flattened(&self) -> Result<Vec<u8>, JsError> {
        self.doc.flattened_copy().map_err(js)
    }

    pub fn font_load(&mut self, key: &str, bytes: Vec<u8>) -> Result<(), JsError> {
        self.doc.font_load(key, bytes).map_err(js)
    }

    // --- existing content ---

    pub fn text_objects(&self, page: u32) -> Result<JsValue, JsError> {
        to_js(&self.doc.text_objects(page).map_err(js)?)
    }

    pub fn text_object_at(&self, page: u32, x: f32, y: f32) -> Result<JsValue, JsError> {
        to_js(&self.doc.text_object_at(page, [x, y]).map_err(js)?)
    }

    /// Applies cleanly or leaves the page untouched (missing_glyphs / layout_changed).
    pub fn text_edit(&mut self, page: u32, index: u32, edit: JsValue) -> Result<(), JsError> {
        let e: crate::TextEdit = serde_wasm_bindgen::from_value(edit).map_err(|e| js(CoreError::Invalid(format!("bad edit: {e}"))))?;
        self.doc.text_edit(page, index, &e).map_err(js)
    }

    /// `at` = [x, y] limits the replacement to the text object under that point on `page`.
    pub fn replace_text(&mut self, query: &str, replacement: &str, case_sensitive: bool, page: Option<u32>, at: Option<Vec<f32>>) -> Result<JsValue, JsError> {
        let at = at.filter(|a| a.len() == 2).map(|a| [a[0], a[1]]);
        to_js(&self.doc.replace_text_at(query, replacement, case_sensitive, page, at).map_err(js)?)
    }


    pub fn image_objects(&self, page: u32) -> Result<JsValue, JsError> {
        to_js(&self.doc.image_objects(page).map_err(js)?)
    }

    pub fn image_object_at(&self, page: u32, x: f32, y: f32) -> Result<JsValue, JsError> {
        to_js(&self.doc.image_object_at(page, [x, y]).map_err(js)?)
    }

    pub fn image_delete(&mut self, page: u32, index: u32) -> Result<(), JsError> {
        self.doc.image_delete(page, index).map_err(js)
    }

    // --- links ---

    pub fn links(&mut self, page: u32) -> Result<JsValue, JsError> {
        to_js(&self.doc.links(page).map_err(js)?)
    }

    pub fn link_create(&mut self, page: u32, rect: Vec<f32>, target: JsValue) -> Result<String, JsError> {
        let t: crate::LinkTarget = serde_wasm_bindgen::from_value(target).map_err(|e| js(CoreError::Invalid(format!("bad target: {e}"))))?;
        let r = <[f32; 4]>::try_from(rect.as_slice()).map_err(|_| js(CoreError::Invalid("bad rect".into())))?;
        self.doc.link_create(page, r, &t).map_err(js)
    }

    pub fn link_update(&mut self, id: &str, target: JsValue) -> Result<(), JsError> {
        let t: crate::LinkTarget = serde_wasm_bindgen::from_value(target).map_err(|e| js(CoreError::Invalid(format!("bad target: {e}"))))?;
        self.doc.link_update(id, &t).map_err(js)
    }

    pub fn link_delete(&mut self, id: &str) -> Result<(), JsError> {
        self.doc.link_delete(id).map_err(js)
    }

    pub fn link_restore(&mut self, id: &str) -> Result<(), JsError> {
        self.doc.link_restore(id).map_err(js)
    }

    // --- object edits (external writer) ---

    pub fn export_bytes(&self) -> Result<Vec<u8>, JsError> {
        self.doc.export_bytes().map_err(js)
    }

    /// Returns whether the edited document has an interactive form.
    pub fn replace_bytes(&mut self, bytes: Vec<u8>, reset: Vec<u32>) -> Result<bool, JsError> {
        self.doc.replace_bytes_reset(bytes, &reset).map_err(js)?;
        Ok(self.doc.has_form())
    }

    /// Protect / unlock / repair: the new bytes open with `password`.
    pub fn replace_bytes_with_password(&mut self, bytes: Vec<u8>, password: Option<String>) -> Result<(), JsError> {
        self.doc.replace_bytes_with_password(bytes, password).map_err(js)
    }

    pub fn display_to_pdf(&self, page: u32, rect: Vec<f32>) -> Result<Vec<f32>, JsError> {
        let r = <[f32; 4]>::try_from(rect.as_slice()).map_err(|_| js(CoreError::Invalid("bad rect".into())))?;
        Ok(self.doc.display_to_pdf(page, r).map_err(js)?.to_vec())
    }

    pub fn detect_fields(&self, page: u32) -> Result<JsValue, JsError> {
        to_js(&self.doc.detect_fields(page).map_err(js)?)
    }

    pub fn stamp_text(&mut self, items: JsValue, style: JsValue) -> Result<(), JsError> {
        let items: Vec<crate::StampItem> = serde_wasm_bindgen::from_value(items).map_err(|e| js(CoreError::Invalid(format!("bad items: {e}"))))?;
        let style: crate::StampStyle = serde_wasm_bindgen::from_value(style).map_err(|e| js(CoreError::Invalid(format!("bad style: {e}"))))?;
        self.doc.stamp_text(&items, &style).map_err(js)
    }

    // --- OCR ---

    pub fn add_text_layer(&mut self, page: u32, words: JsValue) -> Result<(), JsError> {
        let w: Vec<crate::OcrWord> = serde_wasm_bindgen::from_value(words).map_err(|e| js(CoreError::Invalid(format!("bad words: {e}"))))?;
        self.doc.add_text_layer(page, &w).map_err(js)
    }

    // --- images / colour ---

    pub fn page_images(&self, page: u32) -> Result<JsValue, JsError> {
        let imgs = self.doc.page_images(page).map_err(js)?;
        let arr = js_sys::Array::new();
        for i in imgs {
            let o = js_sys::Object::new();
            match i {
                crate::ExtractedImage::Jpeg { bytes } => {
                    js_sys::Reflect::set(&o, &"kind".into(), &"jpeg".into()).ok();
                    js_sys::Reflect::set(&o, &"bytes".into(), &js_sys::Uint8Array::from(bytes.as_slice())).ok();
                }
                crate::ExtractedImage::Rgba { width, height, rgba } => {
                    js_sys::Reflect::set(&o, &"kind".into(), &"rgba".into()).ok();
                    js_sys::Reflect::set(&o, &"width".into(), &width.into()).ok();
                    js_sys::Reflect::set(&o, &"height".into(), &height.into()).ok();
                    js_sys::Reflect::set(&o, &"bytes".into(), &js_sys::Uint8Array::from(rgba.as_slice())).ok();
                }
            }
            arr.push(&o);
        }
        Ok(arr.into())
    }

    /// Returns the pages left in colour because recolouring would move their text.
    pub fn grayscale(&mut self, pages: Vec<u32>, rasterize: bool) -> Result<Vec<u32>, JsError> {
        self.doc.grayscale(&pages, rasterize).map_err(js)
    }

    // --- page tools ---

    pub fn crop_pages(&mut self, pages: Vec<u32>, margins: Vec<f32>) -> Result<(), JsError> {
        let m = <[f32; 4]>::try_from(margins.as_slice()).map_err(|_| js(CoreError::Invalid("bad margins".into())))?;
        self.doc.crop_pages(&pages, m).map_err(js)
    }

    pub fn flip_pages(&mut self, pages: Vec<u32>, horizontal: bool) -> Result<(), JsError> {
        self.doc.flip_pages(&pages, horizontal).map_err(js)
    }

    pub fn resize_pages(&mut self, pages: Vec<u32>, width: f32, height: f32) -> Result<(), JsError> {
        self.doc.resize_pages(&pages, (width, height)).map_err(js)
    }

    pub fn n_up(&self, cols: u8, rows: u8, width: f32, height: f32) -> Result<Vec<u8>, JsError> {
        self.doc.n_up(cols, rows, (width, height)).map_err(js)
    }

    pub fn split_pages_in_half(&mut self, pages: Vec<u32>) -> Result<(), JsError> {
        self.doc.split_pages_in_half(&pages).map_err(js)
    }

    /// `kinds` empty = all kinds.
    pub fn remove_annotations(&mut self, kinds: JsValue) -> Result<u32, JsError> {
        let k: Vec<crate::AnnotKind> = serde_wasm_bindgen::from_value(kinds).map_err(|e| js(CoreError::Invalid(format!("bad kinds: {e}"))))?;
        self.doc.remove_annotations(if k.is_empty() { None } else { Some(&k) }).map_err(js)
    }

    // --- forms ---

    pub fn has_form(&self) -> bool {
        self.doc.has_form()
    }

    pub fn form_fields(&mut self, page: u32) -> Result<JsValue, JsError> {
        to_js(&self.doc.form_fields(page).map_err(js)?)
    }

    pub fn form_set_text(&mut self, id: &str, value: &str) -> Result<(), JsError> {
        self.doc.form_set_text(id, value).map_err(js)
    }

    pub fn form_set_checked(&mut self, id: &str, on: bool) -> Result<(), JsError> {
        self.doc.form_set_checked(id, on).map_err(js)
    }

    pub fn form_set_choice(&mut self, id: &str, value: &str) -> Result<(), JsError> {
        self.doc.form_set_choice(id, value).map_err(js)
    }

    // --- pages ---

    pub fn delete_pages(&mut self, pages: Vec<u32>) -> Result<(), JsError> {
        self.doc.delete_pages(&pages).map_err(js)
    }

    pub fn rotate_pages(&mut self, pages: Vec<u32>, quarter_turns: i32) -> Result<(), JsError> {
        self.doc.rotate_pages(&pages, quarter_turns).map_err(js)
    }

    pub fn insert_blank(&mut self, at: u32, width: f32, height: f32) -> Result<(), JsError> {
        self.doc.insert_blank(at, (width, height)).map_err(js)
    }

    pub fn move_pages(&mut self, order: Vec<u32>) -> Result<(), JsError> {
        self.doc.move_pages(&order).map_err(js)
    }

    pub fn import_pages(&mut self, bytes: Vec<u8>, password: Option<String>, at: u32) -> Result<u32, JsError> {
        self.doc.import_pages(bytes, password.as_deref(), at).map_err(js)
    }

    pub fn extract_pages(&self, pages: Vec<u32>) -> Result<Vec<u8>, JsError> {
        self.doc.extract_pages(&pages).map_err(js)
    }

    /// Stores the id map under `id` and returns the document bytes for the worker to keep.
    pub fn snapshot(&mut self, id: u32) -> Result<Vec<u8>, JsError> {
        let mut s = self.doc.snapshot().map_err(js)?;
        let bytes = std::mem::take(&mut s.bytes);
        self.snapshots.insert(id, s);
        Ok(bytes)
    }

    pub fn restore(&mut self, id: u32, bytes: Vec<u8>) -> Result<(), JsError> {
        let s = self.snapshots.get(&id).ok_or_else(|| js(CoreError::Invalid("snapshot expired".into())))?;
        self.doc.restore_bytes(bytes, s).map_err(js)
    }

    pub fn drop_snapshot(&mut self, id: u32) {
        self.snapshots.remove(&id);
    }
}
