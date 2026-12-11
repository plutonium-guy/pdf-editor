use crate::{geom::to_display_rect, CoreError, Document};
use pdfium_render::prelude::*;

/// One search match. Rects are `[x, y, w, h]` in display space (top-left origin, points).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Hit {
    pub page: u32,
    pub rects: Vec<[f32; 4]>,
}

/// Matches in document order, stopped after `limit` (then `truncated` is true).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct SearchResult {
    pub hits: Vec<Hit>,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct OutlineItem {
    pub title: String,
    pub page: Option<u32>,
    pub children: Vec<OutlineItem>,
}

impl Document<'_> {
    /// All matches in document order; one Hit per match (a match spanning lines has several rects).
    pub fn search(&self, query: &str, case_sensitive: bool) -> Result<Vec<Hit>, CoreError> {
        Ok(self.search_limited(query, case_sensitive, usize::MAX)?.hits)
    }

    /// Like `search`, but stops after `limit` matches so huge result sets stay cheap.
    pub fn search_limited(&self, query: &str, case_sensitive: bool, limit: usize) -> Result<SearchResult, CoreError> {
        let mut hits = Vec::new();
        if query.is_empty() {
            return Ok(SearchResult { hits, truncated: false });
        }
        let opts = PdfSearchOptions::new().match_case(case_sensitive);
        for i in 0..self.page_count() {
            let page = self.page(i)?;
            let text = page.text()?;
            let search = text.search(query, &opts)?;
            for segments in search.iter(PdfSearchDirection::SearchForward) {
                let rects = segments
                    .iter()
                    .map(|s| to_display_rect(&page, &s.bounds()))
                    .collect::<Result<Vec<_>, _>>()?;
                if hits.len() == limit {
                    return Ok(SearchResult { hits, truncated: true });
                }
                hits.push(Hit { page: i, rects });
            }
        }
        Ok(SearchResult { hits, truncated: false })
    }

    pub fn page_text(&self, index: u32) -> Result<String, CoreError> {
        // PdfPageText::all() bounds the text by the page size *after* /Rotate, which misses
        // text on rotated pages; bound by a rect larger than any page instead.
        let big = PdfRect::new_from_values(-1.0e6, -1.0e6, 1.0e6, 1.0e6);
        Ok(self.page(index)?.text()?.inside_rect(big))
    }

    pub fn outline(&self) -> Vec<OutlineItem> {
        fn build(b: PdfBookmark) -> OutlineItem {
            OutlineItem {
                title: b.title().unwrap_or_default(),
                page: b.destination().and_then(|d| d.page_index().ok()).map(|p| p as u32),
                children: b.iter_direct_children().map(build).collect(),
            }
        }
        // Walk next_sibling by hand: iter_siblings() on a parentless root skips the root itself.
        let mut items = Vec::new();
        let mut cur = self.doc.bookmarks().root();
        while let Some(b) = cur {
            cur = b.next_sibling();
            items.push(build(b));
        }
        items
    }
}
