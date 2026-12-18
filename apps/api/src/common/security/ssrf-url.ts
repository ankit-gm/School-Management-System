import * as net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.aws.internal',
  'metadata.azure.internal',
]);

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 ("this host")
  if (a === 10) return true; // RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 CGNAT
  if (a === 127) return true; // Loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && parts[2] === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isBlockedIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase();
  if (ip === '::' || ip === '::1') return true;

  // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254
  const v4MappedPrefix = '::ffff:';
  if (ip.startsWith(v4MappedPrefix)) {
    const tail = ip.slice(v4MappedPrefix.length);
    if (net.isIPv4(tail)) {
      return isBlockedIpv4(tail);
    }
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0]!, 16);
      const lo = Number.parseInt(hexParts[1]!, 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const reconstructed = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isBlockedIpv4(reconstructed);
      }
    }
    return true;
  }

  // Strip zone index if any, inspect first hextet
  const clean = ip.split('%')[0] ?? ip;
  const firstHextet = Number.parseInt(clean.split(':')[0] || '0', 16);
  if (!Number.isFinite(firstHextet)) return true;
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique local address
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-local
  if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
  return false;
}

/**
 * Validates that an outbound provider webhook/API URL uses HTTPS and does not
 * resolve syntactically to loopback, link-local, metadata, or private ranges (SSRF guard).
 */
export function validateExternalHttpsUrl(rawUrl: string, label = 'External API URL'): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use https:// (received ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not embed URL credentials`);
  }

  const host = parsed.hostname.replace(/\.+$/, '').replace(/^\[(.*)\]$/, '$1').toLowerCase();
  if (!host) {
    throw new Error(`${label} must contain a valid hostname`);
  }
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`${label} targets a restricted internal/loopback hostname`);
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4 && isBlockedIpv4(host)) {
    throw new Error(`${label} targets a private, loopback, or metadata IPv4 range`);
  }
  if (ipVersion === 6 && isBlockedIpv6(host)) {
    throw new Error(`${label} targets a private, loopback, or link-local IPv6 range`);
  }

  return parsed;
}

export const MAX_PROVIDER_RESPONSE_BYTES = 64 * 1024;

/**
 * Reads an HTTP response body up to `maxBytes` without buffering unbounded payloads
 * or exposing raw upstream bodies in errors.
 */
export async function readBoundedResponseText(
  response: Response,
  maxBytes = MAX_PROVIDER_RESPONSE_BYTES,
): Promise<string> {
  const declaredLen = response.headers?.get?.('content-length');
  if (declaredLen) {
    const parsedLen = Number.parseInt(declaredLen, 10);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      await response.body?.cancel?.().catch(() => undefined);
      throw new Error(`Provider response exceeded ${maxBytes} byte safety limit`);
    }
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`Provider response exceeded ${maxBytes} byte safety limit`);
    }
    return buf.toString('utf8');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Provider response exceeded ${maxBytes} byte safety limit`);
      }
      chunks.push(value);
    }
  }

  return Buffer.concat(chunks, total).toString('utf8');
}
