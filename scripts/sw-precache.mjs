/** Which built files the service worker precaches (paths relative to dist/). */
export function precacheList(files) {
  const keep = files.filter(
    (f) =>
      !f.endsWith('.map') &&
      f !== 'sw.js' &&
      // Only for link previews on social sites.
      f !== 'og.png' &&
      // OCR (~4 MB) is fetched on first use and cached then, like fonts.
      !f.startsWith('ocr/') &&
      !f.split('/').some((part) => part.startsWith('.')) &&
      /\.(html|js|mjs|css|wasm|png|svg|webmanifest)$/.test(f),
  );
  // "./" is what the browser requests for the app's start URL.
  return ['./', ...keep.sort()];
}
