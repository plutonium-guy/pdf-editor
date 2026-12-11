//! AcroForm fields. Values are changed through PDFium's own form-fill API (FORM_*), the same
//! path a click or keystroke takes in a PDFium viewer, so radio groups, choice fields and
//! appearance streams stay consistent. Field ids are the widget annotations' ids from
//! `AnnotMap`.

use crate::annot::{load_page, Rect};
use crate::error::CoreError;
use crate::geom::to_display_rect;
use crate::Document;
use pdfium_render::prelude::*;
use serde::Serialize;
use std::os::raw::c_int;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FieldKind {
    Text,
    Checkbox,
    Radio,
    Combo,
    List,
    Button,
    Signature,
    Other,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldInfo {
    pub id: String,
    pub page: u32,
    pub kind: FieldKind,
    pub name: String,
    /// Display space, like annotations.
    pub rect: Rect,
    pub value: Option<String>,
    pub checked: bool,
    pub options: Vec<String>,
    pub multiline: bool,
    pub read_only: bool,
}

fn invalid(msg: &str) -> CoreError {
    CoreError::Invalid(msg.into())
}

fn field_info(id: String, page: u32, p: &PdfPage, field: &PdfFormField, bounds: &PdfRect) -> Result<FieldInfo, CoreError> {
    use PdfFormFieldType as T;
    let kind = match field.field_type() {
        T::Text => FieldKind::Text,
        T::Checkbox => FieldKind::Checkbox,
        T::RadioButton => FieldKind::Radio,
        T::ComboBox => FieldKind::Combo,
        T::ListBox => FieldKind::List,
        T::PushButton => FieldKind::Button,
        T::Signature => FieldKind::Signature,
        T::Unknown => FieldKind::Other,
    };
    let labels = |o: &PdfFormFieldOptions| o.iter().filter_map(|x| x.label().cloned()).collect::<Vec<_>>();
    // A checkbox / radio widget shows its on state when /AS names it (anything but /Off).
    // pdfium-render's is_checked misreports radio buttons whose group has no value, and
    // FPDFAnnot_IsChecked only works while a form page view is open.
    let checked = matches!(kind, FieldKind::Checkbox | FieldKind::Radio)
        && field.appearance_stream().is_some_and(|s| !s.is_empty() && s.trim_start_matches('/') != "Off");
    let (value, options, multiline) = if let Some(f) = field.as_text_field() {
        // PDFium stores line breaks as "\r" / "\r\n".
        (f.value().map(|v| v.replace("\r\n", "\n").replace('\r', "\n")), vec![], f.is_multiline())
    } else if let Some(f) = field.as_combo_box_field() {
        (f.value(), labels(f.options()), false)
    } else if let Some(f) = field.as_list_box_field() {
        (f.value(), labels(f.options()), false)
    } else {
        (None, vec![], false)
    };
    let editable = matches!(kind, FieldKind::Text | FieldKind::Checkbox | FieldKind::Radio | FieldKind::Combo | FieldKind::List);
    Ok(FieldInfo {
        id,
        page,
        kind,
        name: field.name().unwrap_or_default(),
        rect: to_display_rect(p, bounds)?,
        value,
        checked,
        options,
        multiline,
        read_only: !editable || field.is_read_only(),
    })
}

/// UTF-16LE, NUL-terminated, as FPDF_WIDESTRING expects.
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

impl Document<'_> {
    /// True when the document has an interactive form (AcroForm).
    pub fn has_form(&self) -> bool {
        self.doc.form().is_some()
    }

    /// Form field widgets on `page`, in annotation order (radio buttons: one per button).
    pub fn form_fields(&mut self, page: u32) -> Result<Vec<FieldInfo>, CoreError> {
        self.ensure_page(page)?;
        let p = load_page(&self.doc, page)?;
        let mut out = Vec::new();
        for i in 0..p.annotations().len() as usize {
            if let Some(f) = self.info_at(&p, page, i)? {
                out.push(f);
            }
        }
        Ok(out)
    }

    fn info_at(&self, p: &PdfPage, page: u32, index: usize) -> Result<Option<FieldInfo>, CoreError> {
        let a = p.annotations().get(index as PdfPageAnnotationIndex)?;
        let Some(field) = a.as_form_field() else { return Ok(None) };
        let id = self.annots.slot_id(page, index).to_string();
        let mut info = field_info(id, page, p, field, &a.bounds()?)?;
        if info.kind == FieldKind::Radio {
            info.value = self.export_value(p, index);
        }
        Ok(Some(info))
    }

    /// A checkbox / radio widget's on-state value (what the group's value becomes when selected).
    fn export_value(&self, p: &PdfPage, index: usize) -> Option<String> {
        let form = self.doc.form()?.handle();
        let b = self.doc.bindings();
        // Like FPDFAnnot_IsChecked, this only answers while a form page view is open.
        unsafe {
            let ph = p.page_handle();
            b.FORM_OnAfterLoadPage(ph, form);
            let h = b.FPDFPage_GetAnnot(ph, index as c_int);
            if h.is_null() {
                b.FORM_OnBeforeClosePage(ph, form);
                return None;
            }
            let len = b.FPDFAnnot_GetFormFieldExportValue(form, h, std::ptr::null_mut(), 0) as usize;
            let mut buf = vec![0u16; len.div_ceil(2).max(1)];
            if len > 0 {
                b.FPDFAnnot_GetFormFieldExportValue(form, h, buf.as_mut_ptr(), (buf.len() * 2) as _);
            }
            b.FPDFPage_CloseAnnot(h);
            b.FORM_OnBeforeClosePage(ph, form);
            let s = String::from_utf16_lossy(&buf);
            let s = s.trim_end_matches('\0');
            (!s.is_empty()).then(|| s.to_string())
        }
    }

    fn field_info_by_id(&self, id: &str) -> Result<FieldInfo, CoreError> {
        let (page, index) = self.annots.find(id).ok_or_else(|| invalid("unknown field"))?;
        let p = load_page(&self.doc, page)?;
        self.info_at(&p, page, index)?.ok_or_else(|| invalid("not a form field"))
    }

    fn field(&mut self, id: &str) -> Result<FieldInfo, CoreError> {
        let info = self.field_info_by_id(id)?;
        if info.read_only {
            return Err(invalid("read-only field"));
        }
        Ok(info)
    }

    /// Runs `f(bindings, form, page, annot)` with the field's widget focused-ready, then commits
    /// (kills focus) and releases the handles.
    fn with_widget<R>(
        &mut self,
        id: &str,
        f: impl FnOnce(&dyn PdfiumLibraryBindings, FPDF_FORMHANDLE, FPDF_PAGE, FPDF_ANNOTATION) -> R,
    ) -> Result<R, CoreError> {
        let (page, index) = self.annots.find(id).ok_or_else(|| invalid("unknown field"))?;
        let form = self.doc.form().ok_or_else(|| invalid("document has no form"))?.handle();
        let b = self.doc.bindings();
        let p = load_page(&self.doc, page)?;
        let ph = p.page_handle();
        unsafe {
            b.FORM_OnAfterLoadPage(ph, form);
            let annot = b.FPDFPage_GetAnnot(ph, index as c_int);
            if annot.is_null() {
                b.FORM_OnBeforeClosePage(ph, form);
                return Err(invalid("unknown field"));
            }
            let r = f(b, form, ph, annot);
            b.FORM_ForceToKillFocus(form);
            b.FPDFPage_CloseAnnot(annot);
            b.FORM_OnBeforeClosePage(ph, form);
            Ok(r)
        }
    }

    pub fn form_set_text(&mut self, id: &str, value: &str) -> Result<(), CoreError> {
        let info = self.field(id)?;
        if info.kind != FieldKind::Text {
            return Err(invalid("not a text field"));
        }
        // PDFium's edit control takes "\r" as the line break.
        let text = wide(&value.replace("\r\n", "\n").replace('\n', "\r"));
        let ok = self.with_widget(id, |b, form, page, annot| unsafe {
            b.is_true(b.FORM_SetFocusedAnnot(form, annot)) && {
                b.FORM_SelectAllText(form, page);
                b.FORM_ReplaceSelection(form, page, text.as_ptr());
                true
            }
        })?;
        if !ok {
            return Err(invalid("could not focus field"));
        }
        Ok(())
    }

    /// Checkbox: sets the state. Radio: `on` selects this button (others in the group clear);
    /// a radio button can't be turned off directly.
    pub fn form_set_checked(&mut self, id: &str, on: bool) -> Result<(), CoreError> {
        let info = self.field(id)?;
        match info.kind {
            FieldKind::Checkbox => {}
            FieldKind::Radio if on => {}
            FieldKind::Radio => return Err(invalid("select another option instead")),
            _ => return Err(invalid("not a checkbox or radio button")),
        }
        if info.checked == on {
            return Ok(());
        }
        let p = load_page(&self.doc, info.page)?;
        let r = crate::geom::to_page_rect(&p, info.rect)?;
        drop(p);
        let (x, y) = (((r.left().value + r.right().value) / 2.0) as f64, ((r.top().value + r.bottom().value) / 2.0) as f64);
        self.with_widget(id, |b, form, page, _| unsafe {
            b.FORM_OnMouseMove(form, page, 0, x, y);
            b.FORM_OnLButtonDown(form, page, 0, x, y);
            b.FORM_OnLButtonUp(form, page, 0, x, y);
        })?;
        if self.field_info_by_id(id)?.checked != on {
            return Err(invalid("could not change the field"));
        }
        Ok(())
    }

    /// Combo / list: selects `value`, which must be one of the field's options.
    pub fn form_set_choice(&mut self, id: &str, value: &str) -> Result<(), CoreError> {
        let info = self.field(id)?;
        if !matches!(info.kind, FieldKind::Combo | FieldKind::List) {
            return Err(invalid("not a choice field"));
        }
        let index = info.options.iter().position(|o| o == value).ok_or_else(|| invalid("unknown option"))?;
        let ok = self.with_widget(id, |b, form, page, annot| unsafe {
            b.is_true(b.FORM_SetFocusedAnnot(form, annot)) && b.is_true(b.FORM_SetIndexSelected(form, page, index as c_int, 1))
        })?;
        if !ok {
            return Err(invalid("could not change the field"));
        }
        Ok(())
    }

    /// The saved document with every page flattened (fields and annotations become page
    /// content). The live document is untouched.
    pub fn flattened_copy(&self) -> Result<Vec<u8>, CoreError> {
        let copy = self.pdfium.load_pdf_from_byte_vec(self.save()?, self.password())?;
        for mut page in copy.pages().iter() {
            page.flatten()?;
        }
        Ok(copy.save_to_bytes()?)
    }
}
