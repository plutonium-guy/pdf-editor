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
  it('protect: with every permission allowed, an empty owner password is the open password', () => {
    expect(protectArgs({ userPassword: 'x', ownerPassword: '', print: true, copy: true, edit: true, forms: true, annotate: true }).slice(0, 4)).toEqual(['--encrypt', 'x', 'x', '256']);
  });
  it('protect: restricted permissions get a random owner password so they are enforced', () => {
    const a = protectArgs({ userPassword: 'x', ownerPassword: '', print: false, copy: true, edit: true, forms: true, annotate: true });
    const b = protectArgs({ userPassword: 'x', ownerPassword: '', print: false, copy: true, edit: true, forms: true, annotate: true });
    expect(a[2]).not.toBe('x');
    expect(a[2]).toMatch(/^[0-9a-f]{32}$/);
    expect(a[2]).not.toBe(b[2]);
  });
  it('unlock', () => {
    expect(unlockArgs('pw')).toEqual(['--password=pw', '--decrypt']);
  });
});
