//! TrueType subsetting that keeps glyph ids: unused glyphs are emptied, the font is cut
//! after the highest glyph used, hinting and layout tables are dropped, and the cmap lists
//! only the kept characters. PDFium embeds the result exactly like the full font (same
//! glyph ids, same widths), so text drawn with it stays valid as the subset grows.

use std::collections::BTreeSet;
use ttf_parser::{Face, RawFace, Tag};

/// Characters every subset carries, so typical Western text never needs a second embed.
pub(crate) fn base_chars() -> impl Iterator<Item = char> {
    (0x20u32..=0x7e)
        .chain(0xa0..=0xff)
        .chain([0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2026, 0x20ac, 0x2122])
        .filter_map(char::from_u32)
}

fn u16_at(d: &[u8], o: usize) -> Option<u16> {
    Some(u16::from_be_bytes(d.get(o..o + 2)?.try_into().ok()?))
}
fn u32_at(d: &[u8], o: usize) -> Option<u32> {
    Some(u32::from_be_bytes(d.get(o..o + 4)?.try_into().ok()?))
}

const ARG_WORDS: u16 = 0x0001;
const HAS_SCALE: u16 = 0x0008;
const MORE: u16 = 0x0020;
const XY_SCALE: u16 = 0x0040;
const TWO_BY_TWO: u16 = 0x0080;
const HAS_INSTRUCTIONS: u16 = 0x0100;

/// Component glyph ids of a composite glyph (empty for simple glyphs).
fn components(g: &[u8]) -> Vec<u16> {
    let mut out = Vec::new();
    if g.len() < 10 || (u16_at(g, 0).unwrap_or(0) as i16) >= 0 {
        return out;
    }
    let mut p = 10;
    while let (Some(flags), Some(gid)) = (u16_at(g, p), u16_at(g, p + 2)) {
        out.push(gid);
        p += 4 + if flags & ARG_WORDS != 0 { 4 } else { 2 };
        p += if flags & HAS_SCALE != 0 { 2 } else if flags & XY_SCALE != 0 { 4 } else if flags & TWO_BY_TWO != 0 { 8 } else { 0 };
        if flags & MORE == 0 {
            break;
        }
    }
    out
}

/// The glyph without its hinting instructions (None if malformed).
fn strip_instructions(g: &[u8]) -> Option<Vec<u8>> {
    if g.is_empty() {
        return Some(Vec::new());
    }
    let contours = u16_at(g, 0)? as i16;
    if contours >= 0 {
        let at = 10 + 2 * contours as usize;
        let len = u16_at(g, at)? as usize;
        let rest = g.get(at + 2 + len..)?;
        let mut out = g.get(..at)?.to_vec();
        out.extend_from_slice(&[0, 0]);
        out.extend_from_slice(rest);
        Some(out)
    } else {
        let mut out = g.to_vec();
        let mut p = 10;
        loop {
            let flags = u16_at(&out, p)?;
            out[p..p + 2].copy_from_slice(&(flags & !HAS_INSTRUCTIONS).to_be_bytes());
            p += 4 + if flags & ARG_WORDS != 0 { 4 } else { 2 };
            p += if flags & HAS_SCALE != 0 { 2 } else if flags & XY_SCALE != 0 { 4 } else if flags & TWO_BY_TWO != 0 { 8 } else { 0 };
            if flags & MORE == 0 {
                break;
            }
        }
        out.truncate(p);
        Some(out)
    }
}

fn cmap_table(map: &[(u32, u16)]) -> Vec<u8> {
    let bmp: Vec<(u16, u16)> = map.iter().filter(|(c, _)| *c < 0xffff).map(|&(c, g)| (c as u16, g)).collect();
    let wide = map.iter().any(|(c, _)| *c > 0xffff);
    // Format 4: one segment per character, plus the closing 0xFFFF segment.
    let seg = bmp.len() + 1;
    let mut f4 = Vec::new();
    let log = 15 - (seg as u16).leading_zeros() as u16;
    let search = 2u16 << log;
    for v in [4u16, 0, 0, (seg * 2) as u16, search, log, (seg * 2) as u16 - search] {
        f4.extend_from_slice(&v.to_be_bytes());
    }
    for &(c, _) in &bmp {
        f4.extend_from_slice(&c.to_be_bytes());
    }
    f4.extend_from_slice(&0xffffu16.to_be_bytes());
    f4.extend_from_slice(&[0, 0]);
    for &(c, _) in &bmp {
        f4.extend_from_slice(&c.to_be_bytes());
    }
    f4.extend_from_slice(&0xffffu16.to_be_bytes());
    for &(c, g) in &bmp {
        f4.extend_from_slice(&g.wrapping_sub(c).to_be_bytes());
    }
    f4.extend_from_slice(&1u16.to_be_bytes());
    f4.extend(std::iter::repeat_n(0u8, seg * 2));
    let len = f4.len() as u16;
    f4[2..4].copy_from_slice(&len.to_be_bytes());

    let mut f12 = Vec::new();
    if wide {
        let groups: Vec<_> = map.iter().collect();
        for v in [12u16, 0] {
            f12.extend_from_slice(&v.to_be_bytes());
        }
        for v in [(16 + 12 * groups.len()) as u32, 0, groups.len() as u32] {
            f12.extend_from_slice(&v.to_be_bytes());
        }
        for &&(c, g) in &groups {
            for v in [c, c, g as u32] {
                f12.extend_from_slice(&v.to_be_bytes());
            }
        }
    }
    let n: u16 = if wide { 2 } else { 1 };
    let mut out = Vec::new();
    for v in [0u16, n] {
        out.extend_from_slice(&v.to_be_bytes());
    }
    let first = 4 + 8 * n as u32;
    out.extend_from_slice(&[0, 3, 0, 1]);
    out.extend_from_slice(&first.to_be_bytes());
    if wide {
        out.extend_from_slice(&[0, 3, 0, 10]);
        out.extend_from_slice(&(first + f4.len() as u32).to_be_bytes());
    }
    out.extend(f4);
    out.extend(f12);
    out
}

fn checksum(d: &[u8]) -> u32 {
    d.chunks(4).fold(0u32, |s, c| {
        let mut b = [0u8; 4];
        b[..c.len()].copy_from_slice(c);
        s.wrapping_add(u32::from_be_bytes(b))
    })
}

fn write_font(mut tables: Vec<(Tag, Vec<u8>)>) -> Vec<u8> {
    tables.sort_by_key(|(t, _)| t.0);
    let n = tables.len() as u16;
    let pow = 1u16 << (15 - n.leading_zeros());
    let mut out = Vec::new();
    out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    for v in [n, pow * 16, pow.trailing_zeros() as u16, n * 16 - pow * 16] {
        out.extend_from_slice(&v.to_be_bytes());
    }
    let mut offset = 12 + 16 * tables.len();
    let mut head_at = None;
    for (tag, data) in &tables {
        out.extend_from_slice(&tag.0.to_be_bytes());
        out.extend_from_slice(&checksum(data).to_be_bytes());
        out.extend_from_slice(&(offset as u32).to_be_bytes());
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        if *tag == Tag::from_bytes(b"head") {
            head_at = Some(offset);
        }
        offset += data.len().div_ceil(4) * 4;
    }
    for (_, data) in &tables {
        out.extend_from_slice(data);
        out.resize(out.len().div_ceil(4) * 4, 0);
    }
    if let Some(h) = head_at {
        let adj = 0xb1b0_afbau32.wrapping_sub(checksum(&out));
        out[h + 8..h + 12].copy_from_slice(&adj.to_be_bytes());
    }
    out
}

/// A subset of the TrueType font `ttf` covering `chars` (characters the font lacks are
/// ignored). None when the font isn't a glyf-based TrueType font or is malformed.
pub(crate) fn subset_ttf(ttf: &[u8], chars: &BTreeSet<char>) -> Option<Vec<u8>> {
    let face = Face::parse(ttf, 0).ok()?;
    let raw = RawFace::parse(ttf, 0).ok()?;
    let t = |name: &[u8; 4]| raw.table(Tag::from_bytes(name));
    let (head, hhea, maxp, hmtx, loca, glyf) = (t(b"head")?, t(b"hhea")?, t(b"maxp")?, t(b"hmtx")?, t(b"loca")?, t(b"glyf")?);
    let num_glyphs = u16_at(maxp, 4)? as usize;
    let long_loca = u16_at(head, 50)? != 0;
    let offset = |i: usize| -> Option<usize> {
        if long_loca { u32_at(loca, i * 4).map(|v| v as usize) } else { u16_at(loca, i * 2).map(|v| v as usize * 2) }
    };
    let glyph = |i: usize| -> Option<&[u8]> {
        let (a, b) = (offset(i)?, offset(i + 1)?);
        if b < a { None } else { glyf.get(a..b) }
    };

    let mut map: Vec<(u32, u16)> = chars.iter().filter_map(|&c| face.glyph_index(c).map(|g| (c as u32, g.0))).collect();
    map.sort();
    let mut keep: BTreeSet<u16> = map.iter().map(|&(_, g)| g).collect();
    keep.insert(0);
    let mut todo: Vec<u16> = keep.iter().copied().collect();
    while let Some(g) = todo.pop() {
        for c in components(glyph(g as usize)?) {
            if (c as usize) < num_glyphs && keep.insert(c) {
                todo.push(c);
            }
        }
    }
    let n = *keep.last()? as usize + 1;

    let mut new_glyf = Vec::new();
    let mut new_loca = Vec::with_capacity((n + 1) * 4);
    for i in 0..n {
        new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
        if keep.contains(&(i as u16)) {
            new_glyf.extend(strip_instructions(glyph(i)?)?);
            new_glyf.resize(new_glyf.len().div_ceil(4) * 4, 0);
        }
    }
    new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());

    let metrics = u16_at(hhea, 34)? as usize;
    let mut new_hmtx = Vec::with_capacity(n * 4);
    for i in 0..n {
        let adv = u16_at(hmtx, 4 * i.min(metrics.saturating_sub(1)))?;
        let lsb = if i < metrics { u16_at(hmtx, 4 * i + 2)? } else { u16_at(hmtx, 4 * metrics + 2 * (i - metrics)).unwrap_or(0) };
        new_hmtx.extend_from_slice(&adv.to_be_bytes());
        new_hmtx.extend_from_slice(&lsb.to_be_bytes());
    }

    let mut new_head = head.to_vec();
    new_head.get_mut(8..12)?.fill(0);
    new_head.get_mut(50..52)?.copy_from_slice(&1u16.to_be_bytes());
    let mut new_hhea = hhea.to_vec();
    new_hhea.get_mut(34..36)?.copy_from_slice(&(n as u16).to_be_bytes());
    let mut new_maxp = maxp.to_vec();
    new_maxp.get_mut(4..6)?.copy_from_slice(&(n as u16).to_be_bytes());
    let mut post = t(b"post").map(|p| p.get(..32).unwrap_or(p).to_vec()).unwrap_or_else(|| vec![0; 32]);
    post.resize(32, 0);
    post[..4].copy_from_slice(&0x0003_0000u32.to_be_bytes());

    let mut tables = vec![
        (Tag::from_bytes(b"head"), new_head),
        (Tag::from_bytes(b"hhea"), new_hhea),
        (Tag::from_bytes(b"maxp"), new_maxp),
        (Tag::from_bytes(b"hmtx"), new_hmtx),
        (Tag::from_bytes(b"loca"), new_loca),
        (Tag::from_bytes(b"glyf"), new_glyf),
        (Tag::from_bytes(b"cmap"), cmap_table(&map)),
        (Tag::from_bytes(b"post"), post),
    ];
    if let Some(d) = t(b"OS/2") {
        tables.push((Tag::from_bytes(b"OS/2"), d.to_vec()));
    }
    tables.push((Tag::from_bytes(b"name"), name_table(&face, ttf, chars)));
    Some(write_font(tables))
}

/// The six capital letters tagging a subset ("ABCDEF+Name"), derived from what it covers.
/// Six capitals derived from the font program and the characters: the same text in a
/// different build of a font (glyphs renumbered) must not share a tag.
fn subset_tag(ttf: &[u8], chars: &BTreeSet<char>) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in ttf {
        h = (h ^ *b as u64).wrapping_mul(0x0100_0000_01b3);
    }
    for c in chars {
        h = (h ^ *c as u64).wrapping_mul(0x0100_0000_01b3);
    }
    (0..6).map(|i| (b'A' + ((h >> (i * 5)) % 26) as u8) as char).collect()
}

/// A name table with the font's copyright, names and licence, the PostScript name tagged as
/// a subset. PDFium uses that name as the BaseFont, and names a page's font resources by
/// BaseFont: two subsets of one font on a page must not share it.
fn name_table(face: &Face, ttf: &[u8], chars: &BTreeSet<char>) -> Vec<u8> {
    let get = |id: u16| {
        face.names().into_iter().filter(|n| n.name_id == id).find_map(|n| if n.is_unicode() { n.to_string() } else { None })
    };
    let mut records: Vec<(u16, String)> = Vec::new();
    for id in [0u16, 1, 2, 3, 4, 5, 6, 13, 14] {
        if let Some(v) = get(id) {
            let v = if id == 6 { format!("{}+{v}", subset_tag(ttf, chars)) } else { v };
            records.push((id, v));
        }
    }
    let mut strings = Vec::new();
    let mut out = Vec::new();
    let count = records.len() as u16;
    for v in [0u16, count, 6 + 12 * count] {
        out.extend_from_slice(&v.to_be_bytes());
    }
    for (id, v) in &records {
        let bytes: Vec<u8> = v.encode_utf16().flat_map(|u| u.to_be_bytes()).collect();
        for x in [3u16, 1, 0x409, *id, bytes.len() as u16, strings.len() as u16] {
            out.extend_from_slice(&x.to_be_bytes());
        }
        strings.extend(bytes);
    }
    out.extend(strings);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn font(file: &str) -> Vec<u8> {
        std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../public/fonts").join(file)).unwrap()
    }

    #[test]
    fn subset_keeps_glyph_ids_and_only_requested_characters() {
        let full = font("LiberationSans-regular.ttf");
        let src = Face::parse(&full, 0).unwrap();
        let chars: BTreeSet<char> = "Hello é".chars().collect();
        let sub = subset_ttf(&full, &chars).unwrap();
        assert!(sub.len() < full.len() / 10, "{} of {}", sub.len(), full.len());
        let f = Face::parse(&sub, 0).unwrap();
        for c in "Hello é".chars() {
            let g = f.glyph_index(c).unwrap();
            assert_eq!(Some(g), src.glyph_index(c), "{c}");
            assert_eq!(f.glyph_hor_advance(g), src.glyph_hor_advance(g));
            if c != ' ' {
                assert_eq!(f.glyph_bounding_box(g), src.glyph_bounding_box(g), "{c}");
            }
        }
        assert_eq!(f.glyph_index('Z'), None);
        let ps = f.names().into_iter().find(|n| n.name_id == 6).and_then(|n| n.to_string()).unwrap();
        assert!(ps.len() == "ABCDEF+LiberationSans".len() && ps.ends_with("+LiberationSans"), "{ps}");
    }

    #[test]
    fn composite_components_and_wide_characters_survive() {
        let full = font("Lato-regular.ttf");
        let src = Face::parse(&full, 0).unwrap();
        let chars: BTreeSet<char> = "ŞĞÅ€".chars().collect();
        let sub = subset_ttf(&full, &chars).unwrap();
        let f = Face::parse(&sub, 0).unwrap();
        for c in chars {
            let g = f.glyph_index(c).unwrap();
            assert_eq!(f.glyph_bounding_box(g), src.glyph_bounding_box(g), "{c}");
        }
    }

    #[test]
    fn subset_tag_differs_between_font_programs_with_the_same_characters() {
        // Builds renumber glyphs, so the tag must follow the font bytes, not just the
        // characters, or PDFium would merge two different subsets on one page.
        let chars: BTreeSet<char> = "Hello".chars().collect();
        let tag = |file: &str| {
            let sub = subset_ttf(&font(file), &chars).unwrap();
            let f = Face::parse(&sub, 0).unwrap();
            let ps = f.names().into_iter().find(|n| n.name_id == 6).and_then(|n| n.to_string()).unwrap();
            ps.split('+').next().unwrap().to_string()
        };
        assert_ne!(tag("LiberationSans-regular.ttf"), tag("Lato-regular.ttf"));
    }
}
