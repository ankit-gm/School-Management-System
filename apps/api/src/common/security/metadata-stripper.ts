import type { PublicMediaVariant } from '@sms/shared';
import sharp from 'sharp';

export function matchesUploadMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (mimeType === 'application/pdf') {
    return buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === '%PDF';
  }
  if (mimeType === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

/**
 * Fully re-encodes raster images via sharp pixel bitmap decoding to destroy
 * all EXIF, XMP, IPTC, ICC profiles, PNG text chunks, and embedded JPEG thumbnails,
 * and scrubs PDF /Info dictionary fields + embedded XMP metadata packets.
 */
export async function stripUploadMetadata(buffer: Buffer, mimeType: string): Promise<Buffer> {
  if (mimeType === 'image/jpeg') {
    return sharp(buffer, { failOn: 'error' })
      .rotate()
      .jpeg({ quality: 90, mozjpeg: false })
      .toBuffer();
  }
  if (mimeType === 'image/png') {
    return sharp(buffer, { failOn: 'error' }).png({ compressionLevel: 9 }).toBuffer();
  }
  if (mimeType === 'image/webp') {
    return sharp(buffer, { failOn: 'error' }).rotate().webp({ quality: 88 }).toBuffer();
  }
  if (mimeType === 'application/pdf') {
    return stripPdfMetadata(buffer);
  }
  return buffer;
}

export async function generatePublicImageVariants(buffer: Buffer): Promise<{
  width: number;
  height: number;
  variants: Record<PublicMediaVariant, { buffer: Buffer; mimeType: string }>;
}> {
  const base = sharp(buffer, { failOn: 'error' }).rotate();
  const meta = await base.metadata();
  const [w320, w640, w1280, jpg640, ogJpg] = await Promise.all([
    sharp(buffer, { failOn: 'error' })
      .rotate()
      .resize({ width: 320, withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer(),
    sharp(buffer, { failOn: 'error' })
      .rotate()
      .resize({ width: 640, withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer(),
    sharp(buffer, { failOn: 'error' })
      .rotate()
      .resize({ width: 1280, withoutEnlargement: true })
      .webp({ quality: 86 })
      .toBuffer(),
    sharp(buffer, { failOn: 'error' })
      .rotate()
      .resize({ width: 640, withoutEnlargement: true })
      .jpeg({ quality: 85, mozjpeg: false })
      .toBuffer(),
    sharp(buffer, { failOn: 'error' })
      .rotate()
      .resize({ width: 1200, height: 630, fit: 'cover', position: 'centre' })
      .jpeg({ quality: 85, mozjpeg: false })
      .toBuffer(),
  ]);

  return {
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    variants: {
      '320w.webp': { buffer: w320, mimeType: 'image/webp' },
      '640w.webp': { buffer: w640, mimeType: 'image/webp' },
      '1280w.webp': { buffer: w1280, mimeType: 'image/webp' },
      '640w.jpg': { buffer: jpg640, mimeType: 'image/jpeg' },
      'og.jpg': { buffer: ogJpg, mimeType: 'image/jpeg' },
    },
  };
}

function stripPdfMetadata(buffer: Buffer): Buffer {
  // Scrub sensitive /Info keys and XMP packets in-place (preserving PDF byte offsets)
  let content = buffer.toString('latin1');
  const keys = ['Author', 'Creator', 'Producer', 'Title', 'Subject', 'Keywords'];
  for (const key of keys) {
    const pattern = new RegExp(`/${key}\\s*\\((?:[^\\\\)]|\\\\.)*\\)`, 'g');
    content = content.replace(pattern, (match) => {
      const prefix = `/${key} (`;
      const spaces = ' '.repeat(Math.max(0, match.length - prefix.length - 1));
      return `${prefix}${spaces})`;
    });
  }
  // Neutralize XMP packet XML contents if present while keeping byte length fixed
  content = content.replace(/<\?xpacket[\s\S]*?<\?xpacket end=[^>]*\?>/g, (match) =>
    ' '.repeat(match.length),
  );
  return Buffer.from(content, 'latin1');
}
