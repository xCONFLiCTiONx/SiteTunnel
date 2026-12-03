// lib/regions.js - Curated privacy-friendly / unrestricted regions, host normalization, and strict protocol guards

export const REGION_CATALOG = [
  { code: "SG", name: "Singapore" },
  { code: "SE", name: "Sweden" },
  { code: "CH", name: "Switzerland" },
  { code: "NL", name: "Netherlands" },
  { code: "IS", name: "Iceland" },
  { code: "NO", name: "Norway" },
  { code: "NZ", name: "New Zealand" },
  { code: "DE", name: "Germany" },
  { code: "CA", name: "Canada" },
  { code: "JP", name: "Japan" }
];

export const DEFAULT_REGION_CODES = ["SG", "SE", "CH", "NL", "IS", "NO", "NZ", "DE", "CA", "JP"];

const REGION_NAME_MAP = new Map(REGION_CATALOG.map((r) => [r.code, r.name]));
const ALLOWED_PROTOCOLS = new Set(["socks5", "https"]);

export function getRegionName(code) {
  const cc = String(code || "").toUpperCase().trim();
  return REGION_NAME_MAP.get(cc) || cc || "Unknown";
}

export function sanitizeRegions(regions) {
  if (!Array.isArray(regions) || regions.length === 0) {
    return [...DEFAULT_REGION_CODES];
  }
  const valid = [];
  for (const r of regions) {
    const cc = String(r || "").toUpperCase().trim();
    if (REGION_NAME_MAP.has(cc) && !valid.includes(cc)) {
      valid.push(cc);
    }
  }
  return valid.length > 0 ? valid : [...DEFAULT_REGION_CODES];
}

/**
 * Strictly allows ONLY "socks5" or "https".
 * Plain "http" and "socks4" are rejected (returns null).
 */
export function normalizeProtocol(proto) {
  const p = String(proto || "").toLowerCase().trim();
  if (ALLOWED_PROTOCOLS.has(p)) return p;
  return null;
}

export function formatProxyDirective(protocol, host, port) {
  const p = normalizeProtocol(protocol);
  if (!p) {
    throw new Error(`Protocol "${protocol}" is blocked. Only SOCKS5 and HTTPS proxies are allowed.`);
  }
  const h = String(host || "").trim();
  const prt = Number(port);
  if (!h || !Number.isInteger(prt) || prt < 1 || prt > 65535) {
    throw new Error("Invalid proxy host or port.");
  }
  return p === "https" ? `HTTPS ${h}:${prt}` : `SOCKS5 ${h}:${prt}`;
}

export function normalizeHost(value) {
  let host = String(value || "").trim().toLowerCase();
  host = host
    .replace(/^https?:\/\//, "")
    .split(/[/?#:]/)[0]
    .replace(/^\*?\./, "")
    .replace(/\.$/, "")
    .replace(/^www\./, "");
  return host;
}

export function hostMatches(host, domain) {
  return host === domain || host.endsWith("." + domain);
}

export function normalizeSites(sites) {
  const input = Array.isArray(sites) ? sites : [];
  const out = [];
  for (const raw of input) {
    const host = normalizeHost(raw);
    if (!host || host.length > 253 || !host.includes(".")) continue;
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)) {
      continue;
    }
    if (!out.includes(host)) out.push(host);
  }
  return out;
}

export function isValidIpv4(ip) {
  if (typeof ip !== "string") return false;
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

export function isPublicIpv4(ip) {
  if (!isValidIpv4(ip)) return false;
  const [a, b] = ip.trim().split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return true;
}

export function isLoopbackHost(host) {
  const h = String(host || "").trim().toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

export function isValidProxyHost(host) {
  const h = String(host || "").trim().toLowerCase();
  if (!h || h.length > 253) return false;
  if (isValidIpv4(h)) return true;
  if (h === "localhost") return true;
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(h);
}
