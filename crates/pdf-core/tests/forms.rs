mod common;
use common::*;
use pdf_core::{CoreError, Document, FieldInfo, FieldKind};

fn fields(d: &mut Document) -> Vec<FieldInfo> {
    d.form_fields(0).unwrap()
}
fn by_name<'f>(fs: &'f [FieldInfo], name: &str) -> &'f FieldInfo {
    fs.iter().find(|f| f.name == name).unwrap_or_else(|| panic!("no field {name}"))
}
fn reopen(d: &Document) -> Document<'static> {
    open_bytes(d.save().unwrap())
}

#[test]
fn lists_all_field_kinds() {
    let mut d = open("form.pdf");
    let fs = fields(&mut d);
    assert_eq!(fs.len(), 8, "{fs:#?}");
    let kinds: Vec<_> = fs.iter().map(|f| (f.name.as_str(), f.kind)).collect();
    for want in [
        ("name", FieldKind::Text),
        ("notes", FieldKind::Text),
        ("agree", FieldKind::Checkbox),
        ("size", FieldKind::Radio),
        ("color", FieldKind::Combo),
        ("fruit", FieldKind::List),
    ] {
        assert!(kinds.contains(&want), "missing {want:?} in {kinds:?}");
    }
    let radios: Vec<_> = fs.iter().filter(|f| f.kind == FieldKind::Radio).map(|f| f.value.clone()).collect();
    assert_eq!(radios, vec![Some("S".into()), Some("M".into()), Some("L".into())], "radio value = its export value");
    assert_eq!(by_name(&fs, "color").options, vec!["Red", "Green", "Blue"]);
    assert_eq!(by_name(&fs, "fruit").options, vec!["Apple", "Pear"]);
    assert!(by_name(&fs, "notes").multiline);
    assert!(!by_name(&fs, "name").multiline);
    for f in &fs {
        let [x, y, w, h] = f.rect;
        assert!(x >= 0.0 && y >= 0.0 && w > 0.0 && h > 0.0 && x + w <= 612.0 && y + h <= 792.0, "{f:?}");
    }
    // name field: pdf-lib y=700 (bottom) h=22 → display top = 792-722 = 70
    let r = by_name(&fs, "name").rect;
    assert!((r[0] - 160.0).abs() < 1.0 && (r[1] - 70.0).abs() < 1.0, "{r:?}");
}

#[test]
fn set_text_round_trips() {
    let mut d = open("form.pdf");
    let id = by_name(&fields(&mut d), "name").id.clone();
    d.form_set_text(&id, "Ada").unwrap();
    assert_eq!(by_name(&fields(&mut d), "name").value.as_deref(), Some("Ada"));
    let mut r = reopen(&d);
    assert_eq!(by_name(&fields(&mut r), "name").value.as_deref(), Some("Ada"));
}

#[test]
fn multiline_text() {
    let mut d = open("form.pdf");
    let id = by_name(&fields(&mut d), "notes").id.clone();
    d.form_set_text(&id, "line one\nline two").unwrap();
    let mut r = reopen(&d);
    assert_eq!(by_name(&fields(&mut r), "notes").value.as_deref(), Some("line one\nline two"));
}

#[test]
fn checkbox_toggle_round_trips() {
    let mut d = open("form.pdf");
    let f = by_name(&fields(&mut d), "agree").clone();
    assert!(!f.checked);
    d.form_set_checked(&f.id, true).unwrap();
    let mut r = reopen(&d);
    assert!(by_name(&fields(&mut r), "agree").checked);
    let id = by_name(&fields(&mut r), "agree").id.clone();
    r.form_set_checked(&id, false).unwrap();
    let mut r2 = reopen(&r);
    assert!(!by_name(&fields(&mut r2), "agree").checked);
}

#[test]
fn radio_selects_one() {
    let mut d = open("form.pdf");
    let radios: Vec<FieldInfo> = fields(&mut d).into_iter().filter(|f| f.kind == FieldKind::Radio).collect();
    d.form_set_checked(&radios[0].id, true).unwrap(); // S
    d.form_set_checked(&radios[1].id, true).unwrap(); // M
    let mut r = reopen(&d);
    let checked: Vec<bool> = fields(&mut r).into_iter().filter(|f| f.kind == FieldKind::Radio).map(|f| f.checked).collect();
    assert_eq!(checked, vec![false, true, false]);
    assert!(matches!(d.form_set_checked(&radios[1].id, false), Err(CoreError::Invalid(_))));
}

#[test]
fn choice_sets_value() {
    let mut d = open("form.pdf");
    let fs = fields(&mut d);
    let color = by_name(&fs, "color").clone();
    let fruit = by_name(&fs, "fruit").clone();
    assert!(!color.read_only && !fruit.read_only);
    d.form_set_choice(&color.id, "Green").unwrap();
    d.form_set_choice(&fruit.id, "Pear").unwrap();
    assert!(matches!(d.form_set_choice(&color.id, "Purple"), Err(CoreError::Invalid(_))));
    let mut r = reopen(&d);
    let fs = fields(&mut r);
    assert_eq!(by_name(&fs, "color").value.as_deref(), Some("Green"));
    assert_eq!(by_name(&fs, "fruit").value.as_deref(), Some("Pear"));
}

#[test]
fn wrong_kind_is_invalid() {
    let mut d = open("form.pdf");
    let fs = fields(&mut d);
    let name = by_name(&fs, "name").id.clone();
    let agree = by_name(&fs, "agree").id.clone();
    assert!(matches!(d.form_set_checked(&name, true), Err(CoreError::Invalid(_))));
    assert!(matches!(d.form_set_text(&agree, "x"), Err(CoreError::Invalid(_))));
    assert!(matches!(d.form_set_choice(&name, "Red"), Err(CoreError::Invalid(_))));
    assert!(matches!(d.form_set_text("a999", "x"), Err(CoreError::Invalid(_))));
}

#[test]
fn flattened_copy_has_no_fields_and_keeps_values() {
    let mut d = open("form.pdf");
    let id = by_name(&fields(&mut d), "name").id.clone();
    d.form_set_text(&id, "Ada").unwrap();
    let flat = d.flattened_copy().unwrap();
    let mut f = open_bytes(flat);
    assert!(f.form_fields(0).unwrap().is_empty());
    assert!(f.page_text(0).unwrap().contains("Ada"), "{}", f.page_text(0).unwrap());
    assert_eq!(fields(&mut d).len(), 8, "live document keeps its fields");
}

#[test]
fn field_ids_match_annotation_ids() {
    let mut d = open("annotated.pdf");
    assert!(d.form_fields(0).unwrap().is_empty());
    assert!(!d.has_form());
    let mut d = open("form.pdf");
    assert!(d.has_form());
    let a: Vec<String> = fields(&mut d).into_iter().map(|f| f.id).collect();
    let b: Vec<String> = fields(&mut d).into_iter().map(|f| f.id).collect();
    assert_eq!(a, b, "stable across calls");
    let annots: Vec<String> = d.annot_list(0).unwrap().into_iter().map(|x| x.id).collect();
    assert!(a.iter().all(|id| !annots.contains(id)));
    let mut uniq = a.clone();
    uniq.sort();
    uniq.dedup();
    assert_eq!(uniq.len(), a.len());
}
