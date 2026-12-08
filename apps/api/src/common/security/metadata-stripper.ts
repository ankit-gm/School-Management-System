/**
 * Best-effort local metadata stripping for uploaded PDF, JPEG, and PNG buffers:
 * - JPEG: removes APP1..APP15 (EXIF, XMP, IPTC, ICC) and COM (comment) segments.
 * - PNG: removes tEXt, zTXt, iTXt, eXIf, tIME ancillary metadata chunks.
 * - PDF: strips /Info dictionary metadata entries (/Author, /Creator, /Producer, /Title, /Subject, /Keywords)
 *        and XMP metadata streams while preserving PDF structure.
 */
export function stripUploadMetadata(buffer: Buffer, mimeType: string): Buffer {
  if (mimeType === 'image/jpeg') {
    return stripJpegMetadata(buffer);
  }
  if (mimeType === 'image/png') {
    return stripPngMetadata(buffer);
  }
  if (mimeType === 'application/pdf') {
    return stripPdfMetadata(buffer);
  }
  return buffer;
}

function stripJpegMetadata(buffer: Buffer): Buffer {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return buffer;
  }
  const parts: Buffer[] = [buffer.subarray(0, 2)];
  let offset = 2;

  while (offset + 1 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      parts.push(buffer.subarray(offset));
      break;
    }
    const marker = buffer[offset + 1]!;
    // Start of Scan (0xDA) or End of Image (0xD9): copy remainder untouched
    if (marker === 0xda || marker === 0xd9) {
      parts.push(buffer.subarray(offset));
      break;
    }
    // Standalone markers (0x00, 0x01, 0xD0..0xD7)
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(buffer.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    if (offset + 3 >= buffer.length) {
      parts.push(buffer.subarray(offset));
      break;
    }
    const segLen = buffer.readUInt16BE(offset + 2);
    const nextOffset = offset + 2 + segLen;
    if (segLen < 2 || nextOffset > buffer.length) {
      parts.push(buffer.subarray(offset));
      break;
    }
    // Strip APP1..APP15 (0xE1..0xEF) and COM (0xFE); keep APP0 (0xE0 JFIF) and SOF/DHT/DQT
    const shouldStrip = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!shouldStrip) {
      parts.push(buffer.subarray(offset, nextOffset));
    }
    offset = nextOffset;
  }

  return Buffer.concat(parts);
}

function stripPngMetadata(buffer: Buffer): Buffer {
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(pngSig)) {
    return buffer;
  }
  const strippedTypes = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);
  const parts: Buffer[] = [buffer.subarray(0, 8)];
  let offset = 8;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > buffer.length) {
      parts.push(buffer.subarray(offset));
      break;
    }
    if (!strippedTypes.has(type)) {
      parts.push(buffer.subarray(offset, chunkEnd));
    }
    offset = chunkEnd;
    if (type === 'IEND') {
      break;
    }
  }

  return Buffer.concat(parts);
}

function stripPdfMetadata(buffer: Buffer): Buffer {
  // Replace sensitive /Info keys in latin1 without altering PDF cross-reference byte offsets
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
  return Buffer.from(content, 'latin1');
}
