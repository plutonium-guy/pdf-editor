//! Link annotations: list (web / email / phone URIs and in-document page links), create,
//! retarget, delete (hidden until save, like other foreign annotations) and restore.

use crate::annot::load_page;
use crate::error::CoreError;
use crate::geom::{to_display_rect, to_page_rect};
use crate::{Document, Rect};
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
pub enum LinkTarget {
    /// https:, mailto:, tel: …
    Uri(String),
    /// Zero-based page in this document.
    Page(u32),
    /// Anything else (launch actions, remote documents…): shown, not editable.
    Other(String),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkInfo {
    pub id: String,
    pub page: u32,
    pub rect: Rect,
    pub target: LinkTarget,
}

fn target_of(link: &PdfLink) -> LinkTarget {
    if let Some(a) = link.action() {
        return match a {
            PdfAction::Uri(u) => LinkTarget::Uri(u.uri().unwrap_or_default()),
            PdfAction::LocalDestination(l) => match l.destination().and_then(|d| d.page_index()) {
                Ok(p) => LinkTarget::Page(p as u32),
                Err(_) => LinkTarget::Other("destination".into()),
            },
            other => LinkTarget::Other(format!("{:?}", other.action_type())),
        };
    }
    match link.destination().map(|d| d.page_index()) {
        Some(Ok(p)) => LinkTarget::Page(p as u32),
        _ => LinkTarget::Other("none".into()),
    }
}

fn uri_of(t: &LinkTarget) -> Result<&str, CoreError> {
    match t {
        LinkTarget::Uri(u) if !u.trim().is_empty() => Ok(u),
        LinkTarget::Uri(_) => Err(CoreError::Invalid("empty link".into())),
        _ => Err(CoreError::Invalid("links to pages can't be written yet".into())),
    }
}

impl Document<'_> {
    pub fn links(&mut self, page: u32) -> Result<Vec<LinkInfo>, CoreError> {
        self.ensure_page(page)?;
        let p = load_page(&self.doc, page)?;
        let mut out = Vec::new();
        for (i, a) in p.annotations().iter().enumerate() {
            let Some(l) = a.as_link_annotation() else { continue };
            if self.annots.is_deleted(page, i) || a.is_hidden() {
                continue;
            }
            let target = l.link().map(|k| target_of(&k)).unwrap_or(LinkTarget::Other("none".into()));
            out.push(LinkInfo { id: self.annots.slot_id(page, i).to_string(), page, rect: to_display_rect(&p, &a.bounds()?)?, target });
        }
        Ok(out)
    }

    pub fn link_create(&mut self, page: u32, rect: Rect, target: &LinkTarget) -> Result<String, CoreError> {
        let uri = uri_of(target)?;
        if !rect.iter().all(|v| v.is_finite()) || rect[2] <= 0.0 || rect[3] <= 0.0 {
            return Err(CoreError::Invalid("bad rect".into()));
        }
        self.ensure_page(page)?;
        let mut p = load_page(&self.doc, page)?;
        let bounds = to_page_rect(&p, rect)?;
        let mut a = p.annotations_mut().create_link_annotation(uri)?;
        a.set_bounds(bounds)?;
        a.set_is_printed(true)?;
        drop(p);
        Ok(self.annots.push_slot(page))
    }

    fn link_at(&self, id: &str) -> Result<(u32, usize), CoreError> {
        let (page, index) = self.annots.find(id).ok_or_else(|| CoreError::Invalid("unknown link".into()))?;
        let p = load_page(&self.doc, page)?;
        if p.annotations().get(index as PdfPageAnnotationIndex)?.as_link_annotation().is_none() {
            return Err(CoreError::Invalid("not a link".into()));
        }
        Ok((page, index))
    }

    pub fn link_update(&mut self, id: &str, target: &LinkTarget) -> Result<(), CoreError> {
        let uri = uri_of(target)?;
        let (page, index) = self.link_at(id)?;
        let p = load_page(&self.doc, page)?;
        let mut a = p.annotations().get(index as PdfPageAnnotationIndex)?;
        let l = a.as_link_annotation_mut().ok_or_else(|| CoreError::Invalid("not a link".into()))?;
        l.set_link(uri)?;
        Ok(())
    }

    pub fn link_delete(&mut self, id: &str) -> Result<(), CoreError> {
        self.link_at(id)?;
        self.annot_delete(id)
    }

    pub fn link_restore(&mut self, id: &str) -> Result<(), CoreError> {
        self.link_at(id)?;
        self.annot_restore(id)
    }
}
