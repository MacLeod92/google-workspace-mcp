import { describe, expect, it } from 'vitest';
import { buildMimeMessage, encodeAddressList, lookupMimeType, splitAddressList } from '../../../services/gmail/mime.js';

describe('lookupMimeType', () => {
  it('returns correct MIME type for known extensions', () => {
    expect(lookupMimeType('report.pdf')).toBe('application/pdf');
    expect(lookupMimeType('invoice.md')).toBe('text/markdown');
    expect(lookupMimeType('photo.jpg')).toBe('image/jpeg');
    expect(lookupMimeType('data.csv')).toBe('text/csv');
    expect(lookupMimeType('archive.zip')).toBe('application/zip');
  });

  it('returns application/octet-stream for unknown extensions', () => {
    expect(lookupMimeType('file.xyz')).toBe('application/octet-stream');
    expect(lookupMimeType('noext')).toBe('application/octet-stream');
  });

  it('is case-insensitive for extensions', () => {
    expect(lookupMimeType('FILE.PDF')).toBe('application/pdf');
    expect(lookupMimeType('image.PNG')).toBe('image/png');
  });

  it('handles filenames without extensions', () => {
    expect(lookupMimeType('Makefile')).toBe('application/octet-stream');
    expect(lookupMimeType('README')).toBe('application/octet-stream');
  });
});

describe('address headers', () => {
  const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');

  it('splitAddressList does not split on a comma inside quotes or angle brackets', () => {
    expect(splitAddressList('"Smith, John" <j@x.com>, a@b.com,<c@d.com>'))
      .toEqual(['"Smith, John" <j@x.com>', 'a@b.com', '<c@d.com>']);
  });

  it('encodeAddressList encodes the display name only', () => {
    expect(encodeAddressList('"Dorota Pałubicka" <d@gmail.com>, plain@x.com'))
      .toBe(`=?UTF-8?B?${b64('Dorota Pałubicka')}?= <d@gmail.com>, plain@x.com`);
  });

  it('encodeAddressList leaves ASCII names readable and quotes specials', () => {
    expect(encodeAddressList('Alice Smith <a@x.com>, "Smith, John" <j@x.com>'))
      .toBe('Alice Smith <a@x.com>, "Smith, John" <j@x.com>');
  });

  it('a long non-ASCII name becomes several encoded words of at most 75 chars', () => {
    const name = 'Żółć'.repeat(20);
    const out = encodeAddressList(`${name} <z@x.com>`);
    const words = out.replace(/ <z@x\.com>$/, '').split(' ');
    expect(words.length).toBeGreaterThan(1);
    for (const w of words) expect(w.length).toBeLessThanOrEqual(75);
    const decoded = words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf-8')).join('');
    expect(decoded).toBe(name);
  });

  it('buildMimeMessage writes a valid To header for a non-ASCII name', () => {
    const raw = buildMimeMessage({ to: 'Dorota Pałubicka <d@gmail.com>', subject: 's', body: 'b' }).toString('utf-8');
    expect(raw).toContain(`To: =?UTF-8?B?${b64('Dorota Pałubicka')}?= <d@gmail.com>\r\n`);
  });
});
