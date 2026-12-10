import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { StorageValidationError } from './validation';

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsLookupAddress[]>;

export interface ByoSsrfGuardOptions {
  env?: Record<string, string | undefined>;
  dnsLookup?: DnsLookupFn;
}

const DEFAULT_DNS_LOOKUP: DnsLookupFn = async (hostname) => {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

const BLOCKED_BYO_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.goog',
  'metadata.google.internal',
  'kubernetes.default',
  'kubernetes.default.svc',
]);

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function isBlockedIpv4(ip: string): boolean {
  const addr = parseIpv4ToUint32(ip);
  if (addr === null) return true;

  const first = (addr >>> 24) & 0xff;
  const second = (addr >>> 16) & 0xff;
  const third = (addr >>> 8) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (first === 127) return true; // 127.0.0.0/8 (Loopback)
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 (Link-Local / Cloud Metadata)
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (first === 192 && second === 0 && third === 0) return true; // 192.0.0.0/24
  if (first === 192 && second === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15
  if (first >= 224) return true; // Multicast & Reserved (224.0.0.0/4, 240.0.0.0/4)

  return false;
}

function expandIpv6Groups(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase().split('%')[0]; // Zone-ID entfernen
  if (!ip) return null;

  // IPv4-eingebettete Endung (z. B. ::ffff:127.0.0.1) in zwei 16-Bit-Gruppen umwandeln
  let normalized = ip;
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4ToUint32(ip.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleParts = normalized.split('::');
  if (doubleParts.length > 2) return null;

  const left = doubleParts[0] ? doubleParts[0].split(':') : [];
  const right = doubleParts.length === 2 && doubleParts[1] ? doubleParts[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (doubleParts.length === 1 && left.length !== 8) return null;
  if (doubleParts.length === 2 && missing < 0) return null;

  const allHex =
    doubleParts.length === 2
      ? [...left, ...Array<string>(missing).fill('0'), ...right]
      : left;

  if (allHex.length !== 8) return null;

  const groups: number[] = [];
  for (const hex of allHex) {
    if (!/^[0-9a-f]{1,4}$/.test(hex)) return null;
    groups.push(parseInt(hex, 16));
  }
  return groups;
}

function isBlockedIpv6(ip: string): boolean {
  const g = expandIpv6Groups(ip);
  if (!g) return true;

  // :: (unspecified) und ::1 (loopback)
  const firstSevenZero = g.slice(0, 7).every((x) => x === 0);
  if (firstSevenZero && (g[7] === 0 || g[7] === 1)) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6) -> eingebettete IPv4 prüfen
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    const v4 = `${(g[6] >>> 8) & 0xff}.${g[6] & 0xff}.${(g[7] >>> 8) & 0xff}.${g[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }

  // fc00::/7 (Unique Local / Private IPv6, inkl. fd00:ec2::254 AWS Metadata)
  if ((g[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (Link-Local)
  if ((g[0] & 0xffc0) === 0xfe80) return true;

  // ff00::/8 (Multicast)
  if ((g[0] & 0xff00) === 0xff00) return true;

  // 64:ff9b::/96 (NAT64)
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    const v4 = `${(g[6] >>> 8) & 0xff}.${g[6] & 0xff}.${(g[7] >>> 8) & 0xff}.${g[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }

  return false;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '');
  const version = isIP(cleaned);
  if (version === 4) return isBlockedIpv4(cleaned);
  if (version === 6) return isBlockedIpv6(cleaned);
  return true;
}

/**
 * Strenger SSRF-Guard für Self-Service-BYO-Storage-Endpoints (Handshake §3.5):
 * - Erzwingt `https://` (außer explizit `ALLOW_INSECURE_BYO_ENDPOINTS=true` für Dev).
 * - Löst Hostnamen per DNS auf und blockiert Loopback-, RFC-1918-, Link-Local-,
 *   CGNAT-, IPv6-ULA- und Cloud-Metadata-Adressen.
 */
export async function assertSafeByoEndpointUrl(
  rawEndpoint: unknown,
  options: ByoSsrfGuardOptions = {}
): Promise<string> {
  if (typeof rawEndpoint !== 'string' || !rawEndpoint.trim()) {
    throw new StorageValidationError('S3-Endpoint-URL ist erforderlich.', 'INVALID_ENDPOINT');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint.trim());
  } catch {
    throw new StorageValidationError(
      'Endpoint muss eine gültige https://-URL sein.',
      'INVALID_ENDPOINT'
    );
  }

  const allowInsecure = options.env?.ALLOW_INSECURE_BYO_ENDPOINTS === 'true';
  if (parsed.protocol !== 'https:' && !(allowInsecure && parsed.protocol === 'http:')) {
    throw new StorageValidationError(
      'Für eigene Speicher-Nodes (BYO) ist aus Sicherheitsgründen ausschließlich https:// zulässig.',
      'BYO_HTTPS_REQUIRED'
    );
  }

  if (parsed.username || parsed.password) {
    throw new StorageValidationError(
      'Endpoint-URL darf keine eingebetteten Zugangsdaten enthalten.',
      'INVALID_ENDPOINT_CREDENTIALS'
    );
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new StorageValidationError('Endpoint enthält keinen gültigen Hostnamen.', 'INVALID_ENDPOINT');
  }

  if (
    !allowInsecure &&
    (BLOCKED_BYO_HOSTNAMES.has(hostname) ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal'))
  ) {
    throw new StorageValidationError(
      `Host "${hostname}" ist als BYO-Endpoint nicht zulässig (lokale oder interne Adresse).`,
      'BLOCKED_BYO_ENDPOINT'
    );
  }

  const literalIpVersion = isIP(hostname);
  if (literalIpVersion !== 0) {
    if (!allowInsecure && isBlockedIpAddress(hostname)) {
      throw new StorageValidationError(
        `IP-Adresse "${hostname}" liegt in einem gesperrten privaten, Loopback- oder Metadaten-Bereich.`,
        'BLOCKED_BYO_ENDPOINT'
      );
    }
    return parsed.toString().replace(/\/+$/, '');
  }

  if (!allowInsecure) {
    const dnsLookup = options.dnsLookup ?? DEFAULT_DNS_LOOKUP;
    let resolved: DnsLookupAddress[];
    try {
      resolved = await dnsLookup(hostname);
    } catch {
      throw new StorageValidationError(
        `DNS-Auflösung für Host "${hostname}" fehlgeschlagen. Bitte prüfe die Endpoint-URL.`,
        'BYO_DNS_RESOLUTION_FAILED'
      );
    }

    if (!Array.isArray(resolved) || resolved.length === 0) {
      throw new StorageValidationError(
        `Für Host "${hostname}" wurden keine gültigen IP-Adressen gefunden.`,
        'BYO_DNS_RESOLUTION_FAILED'
      );
    }

    for (const entry of resolved) {
      if (isBlockedIpAddress(entry.address)) {
        throw new StorageValidationError(
          `Host "${hostname}" löst auf eine gesperrte interne oder Metadaten-IP (${entry.address}) auf.`,
          'BLOCKED_BYO_ENDPOINT'
        );
      }
    }
  }

  return parsed.toString().replace(/\/+$/, '');
}
