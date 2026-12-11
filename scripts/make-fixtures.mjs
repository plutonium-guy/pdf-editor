// Generates deterministic test PDFs into tests/fixtures/.
// encrypted.pdf needs `uv` (runs pypdf in a throwaway env); big.pdf is gitignored.
import { PDFDocument, StandardFonts, PDFName, PDFNumber, PDFString, degrees, rgb } from 'pdf-lib';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';

/** Minimal PNG encoder (RGB, 8-bit) for fixture images. */
function png(w, h, pixel) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) raw.set(pixel(x, y), y * (w * 3 + 1) + 1 + x * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'tests/fixtures');
mkdirSync(out, { recursive: true });
const LETTER = [612, 792];

async function doc() {
  const d = await PDFDocument.create();
  d.setCreationDate(new Date(0));
  d.setModificationDate(new Date(0));
  return [d, await d.embedFont(StandardFonts.Helvetica)];
}
async function save(d, name) {
  writeFileSync(join(out, name), await d.save({ useObjectStreams: false }));
  console.log('wrote', name);
}

// three-pages.pdf
{
  const [d, font] = await doc();
  for (let n = 1; n <= 3; n++) {
    const p = d.addPage(LETTER);
    p.drawText(`Page ${n} alpha`, { x: 72, y: 700, size: 24, font });
    if (n === 2) p.drawText('SECRET-TOKEN-42', { x: 72, y: 600, size: 18, font });
  }
  await save(d, 'three-pages.pdf');
}

// mixed-sizes.pdf
{
  const [d, font] = await doc();
  for (const [i, size] of [[612, 792], [1190.55, 841.89], [200, 600]].entries()) {
    const p = d.addPage(size);
    p.drawText(`Size ${i + 1}`, { x: 20, y: size[1] - 60, size: 18, font });
  }
  await save(d, 'mixed-sizes.pdf');
}

// rotated.pdf
{
  const [d, font] = await doc();
  const p = d.addPage(LETTER);
  p.drawText('Rotated page', { x: 72, y: 700, size: 24, font });
  p.setRotation(degrees(90));
  await save(d, 'rotated.pdf');
}

// outline.pdf: Intro→p1, Body→p2 (child Detail→p3)
{
  const [d, font] = await doc();
  const pages = [1, 2, 3].map((n) => {
    const p = d.addPage(LETTER);
    p.drawText(`Outline page ${n}`, { x: 72, y: 700, size: 24, font });
    return p;
  });
  const ctx = d.context;
  const dest = (p) => ctx.obj([p.ref, PDFName.of('XYZ'), null, null, null]);
  const outlineRef = ctx.nextRef(), introRef = ctx.nextRef(), bodyRef = ctx.nextRef(), detailRef = ctx.nextRef();
  ctx.assign(detailRef, ctx.obj({ Title: PDFString.of('Detail'), Parent: bodyRef, Dest: dest(pages[2]) }));
  ctx.assign(bodyRef, ctx.obj({ Title: PDFString.of('Body'), Parent: outlineRef, Prev: introRef, Dest: dest(pages[1]), First: detailRef, Last: detailRef, Count: PDFNumber.of(1) }));
  ctx.assign(introRef, ctx.obj({ Title: PDFString.of('Intro'), Parent: outlineRef, Next: bodyRef, Dest: dest(pages[0]) }));
  ctx.assign(outlineRef, ctx.obj({ Type: 'Outlines', First: introRef, Last: bodyRef, Count: PDFNumber.of(3) }));
  d.catalog.set(PDFName.of('Outlines'), outlineRef);
  await save(d, 'outline.pdf');
}

// annotated.pdf: three-pages.pdf whose page 1 has a foreign Square (red, author Alice) and a Text note
{
  const d = await PDFDocument.load(readFileSync(join(out, 'three-pages.pdf')));
  const ctx = d.context;
  const page = d.getPage(0);
  const square = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [100, 500, 300, 600], C: [1, 0, 0],
    BS: { W: 2 }, T: PDFString.of('Alice'), Contents: PDFString.of('Check this'), F: 4,
  }));
  const note = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [400, 700, 420, 720], C: [1, 0.8, 0],
    Contents: PDFString.of('A note'), Name: 'Comment', F: 4,
  }));
  page.node.set(PDFName.of('Annots'), ctx.obj([square, note]));
  await save(d, 'annotated.pdf');
}

// form.pdf: one page with text, multiline text, checkbox, radio group (S/M/L), dropdown, list
{
  const [d, font] = await doc();
  const p = d.addPage(LETTER);
  const form = d.getForm();
  const label = (t, y) => p.drawText(t, { x: 72, y: y + 6, size: 12, font });
  label('Name', 700);
  form.createTextField('name').addToPage(p, { x: 160, y: 700, width: 200, height: 22, font });
  label('Notes', 600);
  const notes = form.createTextField('notes');
  notes.enableMultiline();
  notes.addToPage(p, { x: 160, y: 600, width: 300, height: 70, font });
  label('Agree', 560);
  form.createCheckBox('agree').addToPage(p, { x: 160, y: 560, width: 18, height: 18 });
  label('Size', 520);
  const size = form.createRadioGroup('size');
  ['S', 'M', 'L'].forEach((v, i) => size.addOptionToPage(v, p, { x: 160 + i * 40, y: 520, width: 18, height: 18 }));
  label('Color', 470);
  const color = form.createDropdown('color');
  color.addOptions(['Red', 'Green', 'Blue']);
  color.addToPage(p, { x: 160, y: 470, width: 120, height: 22, font });
  label('Fruit', 400);
  const fruit = form.createOptionList('fruit');
  fruit.addOptions(['Apple', 'Pear']);
  fruit.addToPage(p, { x: 160, y: 380, width: 120, height: 40, font });
  await save(d, 'form.pdf');
}

// many-hits.pdf: 1200 occurrences of "zebra" (12 pages × 25 lines × 4) for the search cap
{
  const [d, font] = await doc();
  for (let n = 0; n < 12; n++) {
    const p = d.addPage(LETTER);
    for (let l = 0; l < 25; l++) p.drawText('zebra zebra zebra zebra', { x: 72, y: 740 - l * 26, size: 14, font });
  }
  await save(d, 'many-hits.pdf');
}

// rotated-lines.pdf: two text lines on a page with /Rotate 90
{
  const [d, font] = await doc();
  const p = d.addPage(LETTER);
  p.drawText('First secret line', { x: 72, y: 700, size: 20, font });
  p.drawText('Second secret line', { x: 72, y: 670, size: 20, font });
  p.setRotation(degrees(90));
  await save(d, 'rotated-lines.pdf');
}

// photo.png: an image to insert (wider than tall, two colours)
writeFileSync(join(out, 'photo.png'), png(160, 100, (x) => (x < 80 ? [229, 72, 77] : [61, 99, 255])));
console.log('wrote photo.png');

// scan.pdf: one page that is only an image (no text objects), like a scan
{
  const [d] = await doc();
  const p = d.addPage(LETTER);
  const img = await d.embedPng(png(120, 80, (x, y) => ((x >> 3) + (y >> 3)) % 2 ? [40, 90, 200] : [230, 230, 240]));
  p.drawImage(img, { x: 100, y: 500, width: 300, height: 200 });
  await save(d, 'scan.pdf');
}

// links.pdf: 2 pages; page 1 has a web link and a link to page 2
{
  const [d, font] = await doc();
  const p1 = d.addPage(LETTER);
  const p2 = d.addPage(LETTER);
  p1.drawText('Visit example.com', { x: 72, y: 700, size: 18, font });
  p1.drawText('Go to page 2', { x: 72, y: 650, size: 18, font });
  p2.drawText('Second page', { x: 72, y: 700, size: 18, font });
  const ctx = d.context;
  const uri = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 695, 240, 718], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.com/') } }));
  const go = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 645, 200, 668], Border: [0, 0, 0], Dest: [p2.ref, PDFName.of('Fit')] }));
  p1.node.set(PDFName.of('Annots'), ctx.obj([uri, go]));
  await save(d, 'links.pdf');
}

// real-text.pdf: text the way real generators write it — TJ-kerned words without space
// characters, word/char spacing and horizontal scaling, a line rotated in the content, and an
// invisible OCR-style layer (Tr 3).
{
  const [d, font] = await doc();
  const p = d.addPage(LETTER);
  const name = p.node.newFontDictionary('F1', font.ref);
  const raw = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  const ops = raw(`
    BT /${name} 18 Tf 1 0 0 1 72 700 Tm [(Hello) -333 (world) -333 (of) -333 (science.)] TJ ET
    BT /${name} 14 Tf 10 Tw 1 0 0 1 72 650 Tm (Justified words here) Tj ET
    BT /${name} 14 Tf 150 Tz 2 Tc 1 0 0 1 72 610 Tm (Wide spaced) Tj ET
    BT /${name} 16 Tf 0 1 -1 0 500 300 Tm (Rotated line) Tj ET
    BT 3 Tr /${name} 12 Tf 1 0 0 1 72 400 Tm (Invisible OCR layer) Tj ET
    BT 0 Tr /${name} 14 Tf 0 Tw 100 Tz 0 Tc 1 0 0 1 72 360 Tm (Plain editable line) Tj ET
  `);
  const stream = d.context.flateStream(ops);
  p.node.set(PDFName.of('Contents'), d.context.register(stream));
  await save(d, 'real-text.pdf');
}

// blank-form.pdf: a "print and fill" form — underscore lines, an empty box and a checkbox square
{
  const [d, font] = await doc();
  const p = d.addPage(LETTER);
  p.drawText('Name: ____________________', { x: 72, y: 700, size: 12, font });
  p.drawText('Date: ____________', { x: 72, y: 660, size: 12, font });
  p.drawText('Comments', { x: 72, y: 620, size: 12, font });
  p.drawRectangle({ x: 72, y: 560, width: 300, height: 50, borderWidth: 1, borderColor: rgb(0, 0, 0) });
  p.drawRectangle({ x: 72, y: 520, width: 12, height: 12, borderWidth: 1, borderColor: rgb(0, 0, 0) });
  p.drawText('I agree to the terms', { x: 90, y: 522, size: 12, font });
  await save(d, 'blank-form.pdf');
}

// multi-widget.pdf: one field ("Date") with a widget at the same spot on both pages
{
  const [d, font] = await doc();
  const p1 = d.addPage(LETTER);
  const p2 = d.addPage(LETTER);
  p1.drawText('Page one', { x: 72, y: 740, size: 14, font });
  p2.drawText('Page two', { x: 72, y: 740, size: 14, font });
  const f = d.getForm().createTextField('Date');
  f.addToPage(p1, { x: 72, y: 680, width: 150, height: 22, font });
  f.addToPage(p2, { x: 72, y: 680, width: 150, height: 22, font });
  await save(d, 'multi-widget.pdf');
}

// corrupt.pdf: truncated three-pages.pdf
writeFileSync(join(out, 'corrupt.pdf'), readFileSync(join(out, 'three-pages.pdf')).subarray(0, 500));
console.log('wrote corrupt.pdf');

// big.pdf: 500 pages
{
  const [d, font] = await doc();
  for (let n = 1; n <= 500; n++) d.addPage(LETTER).drawText(`Big page ${n}`, { x: 72, y: 700, size: 24, font });
  await save(d, 'big.pdf');
}

// encrypted.pdf: AES-256, user+owner password "secret"
try {
  execFileSync('uv', ['run', '--quiet', '--no-project', '--with', 'pypdf[crypto]==5.*', 'python', '-I', '-c',
    `import sys
from pypdf import PdfReader, PdfWriter
w = PdfWriter(clone_from=PdfReader(sys.argv[1]))
w.encrypt("secret", "secret", algorithm="AES-256")
w.write(sys.argv[2])`, join(out, 'three-pages.pdf'), join(out, 'encrypted.pdf')], { stdio: 'inherit' });
  console.log('wrote encrypted.pdf');
} catch (e) {
  console.error('encrypted.pdf skipped: install uv (https://docs.astral.sh/uv/) to generate it');
  process.exitCode = 1;
}
