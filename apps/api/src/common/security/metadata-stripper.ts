import sharp from 'sharp';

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
  if (mimeType === 'application/pdf') {
    return stripPdfMetadata(buffer);
  }
  return buffer;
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
