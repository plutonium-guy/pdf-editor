import { describe, expect, it } from 'vitest';
import { compressArgs, protectArgs, unlockArgs } from '../../src/edit/qpdf-args';

describe('qpdf args', () => {
  it('compress: object streams and recompressed streams', () => {
    expect(compressArgs()).toEqual(['--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9']);
  });
  it('protect: AES-256 with permissions', () => {
    expect(protectArgs({ userPassword: 'open', ownerPassword: 'own', print: false, copy: true, edit: false, forms: true, annotate: false })).toEqual([
      '--encrypt', 'open', 'own', '256', '--print=none', '--extract=y', '--modify=none', '--form=y', '--annotate=n', '--',
    ]);
  });
  it('protect: owner password defaults to the user password when empty', () => {
    expect(protectArgs({ userPassword: 'x', ownerPassword: '', print: true, copy: true, edit: true, forms: true, annotate: true }).slice(0, 4)).toEqual(['--encrypt', 'x', 'x', '256']);
  });
  it('unlock', () => {
    expect(unlockArgs('pw')).toEqual(['--password=pw', '--decrypt']);
  });
});
