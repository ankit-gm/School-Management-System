import type PDFKit from 'pdfkit';

export const NOTO_SANS_PATH = require.resolve(
  '@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf',
);
export const NOTO_DEVANAGARI_PATH = require.resolve(
  '@expo-google-fonts/noto-sans-devanagari/400Regular/NotoSansDevanagari_400Regular.ttf',
);

const DEVANAGARI_SEGMENT_RE = /([\u0900-\u097F\u0964-\u0965]+)/g;
const HAS_DEVANAGARI_RE = /[\u0900-\u097F]/;

export function registerMultilingualFonts(doc: PDFKit.PDFDocument): void {
  doc.registerFont('NotoSans', NOTO_SANS_PATH);
  doc.registerFont('NotoDevanagari', NOTO_DEVANAGARI_PATH);
}

/**
 * Renders mixed Latin/punctuation/INR/special-character text and Hindi (Devanagari)
 * runs seamlessly on a single line using the registered Noto Sans fonts.
 */
export function writeMultilingualText(
  doc: PDFKit.PDFDocument,
  text: string,
  options?: PDFKit.Mixins.TextOptions,
): void {
  const parts = text.split(DEVANAGARI_SEGMENT_RE).filter((p) => p.length > 0);
  if (parts.length === 0) {
    doc.font('NotoSans').text('', options);
    return;
  }

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const isLast = i === parts.length - 1;
    const fontName = HAS_DEVANAGARI_RE.test(part) ? 'NotoDevanagari' : 'NotoSans';
    doc.font(fontName).text(part, {
      ...options,
      continued: !isLast,
    });
  }
}
