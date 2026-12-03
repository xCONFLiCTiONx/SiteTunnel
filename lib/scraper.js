// lib/scraper.js - Scrapes live SOCKS5 and HTTPS free proxies from resilient CDN/GitHub feeds
// Plain HTTP and SOCKS4 proxies are strictly excluded.

import {
  getRegionName,
  isPublicIpv4,
  normalizeProtocol,
  sanitizeRegions
} from "./regions.js";

const FEEDS = {
  proxiflySocks5: [
    "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/protocols/socks5/data.json",
    "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/socks5/data.json"
  ],
  proxiflyHttps: [
    "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/protocols/https/data.json",
    "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/https/data.json"
  ],
  vakhovAll: [
    "https://cdn.jsdelivr.net/gh/vakhov/fresh-proxy-list@master/proxylist.json",
    "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/proxylist.json"
  ]
};

async function fetchJsonWithFallback(urls, timeoutMs = 10000) {
  let lastErr = null;
  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { cache: "no-store", signal: controller.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.json();
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error("Proxy feed unavailable");
}

function normalizeAnonymity(raw) {
  const s = String(raw || "").toLowerCase().trim();
  if (s === "elite" || s === "high" || s === "4" || s === "3") return "elite";
  if (s === "anonymous" || s === "2") return "anonymous";
  return "standard";
}

function computeRankScore(entry) {
  let score = 0;
  // Both HTTPS (TLS-encrypted tunnel) and SOCKS5 (remote DNS) are secure
  score += entry.protocol === "https" ? 24 : 22;

  if (entry.anonymity === "elite") score += 20;
  else if (entry.anonymity === "anonymous") score += 12;

  if (typeof entry.uptime === "number" && Number.isFinite(entry.uptime)) {
    score += Math.round((entry.uptime / 100) * 30);
  } else {
    score += 12;
  }

  if (typeof entry.latencyMs === "number" && entry.latencyMs > 0) {
    if (entry.latencyMs <= 150) score += 25;
    else if (entry.latencyMs <= 350) score += 20;
    else if (entry.latencyMs <= 700) score += 14;
    else if (entry.latencyMs <= 1500) score += 7;
    else score += 2;
  } else {
    score += 8;
  }

  if (entry.sources.length > 1) score += 12;
  if (entry.feedScore > 1) score += Math.min(10, entry.feedScore * 2);

  return score;
}

export async function scrapeFreeProxies(options = {}) {
  const regions = sanitizeRegions(options.regions);
  const regionSet = new Set(regions);
  const protocolFilter = ["all", "socks5", "https"].includes(options.protocolFilter)
    ? options.protocolFilter
    : "all";
  const maxResults = Number(options.maxResults) > 0 ? Number(options.maxResults) : 120;

  const map = new Map();
  const errors = [];

  function upsert(item) {
    const protocol = normalizeProtocol(item.protocol);
    if (!protocol) return; // Rejects plain HTTP & SOCKS4
    if (protocolFilter !== "all" && protocol !== protocolFilter) return;

    const host = String(item.host || "").trim();
    const port = Number(item.port);
    if (!isPublicIpv4(host) || !Number.isInteger(port) || port < 1 || port > 65535) return;

    const country = String(item.country || "").toUpperCase().trim();
    if (!regionSet.has(country)) return;

    const key = `${protocol}://${host}:${port}`;
    const existing = map.get(key);
    if (existing) {
      if (!existing.sources.includes(item.source)) existing.sources.push(item.source);
      if (item.city && item.city !== "Unknown" && !existing.city) existing.city = item.city;
      if (typeof item.latencyMs === "number" && item.latencyMs > 0) {
        existing.latencyMs = existing.latencyMs
          ? Math.min(existing.latencyMs, item.latencyMs)
          : Math.round(item.latencyMs);
      }
      if (typeof item.uptime === "number") {
        existing.uptime = existing.uptime != null
          ? Math.max(existing.uptime, Math.round(item.uptime))
          : Math.round(item.uptime);
      }
      if (item.anonymity === "elite" || (item.anonymity === "anonymous" && existing.anonymity === "standard")) {
        existing.anonymity = item.anonymity;
      }
      existing.feedScore = Math.max(existing.feedScore, item.feedScore || 0);
    } else {
      map.set(key, {
        id: key,
        host,
        port,
        protocol,
        country,
        countryName: getRegionName(country),
        city: item.city && item.city !== "Unknown" ? item.city : "",
        anonymity: item.anonymity || "standard",
        latencyMs: typeof item.latencyMs === "number" && item.latencyMs > 0 ? Math.round(item.latencyMs) : null,
        uptime: typeof item.uptime === "number" ? Math.round(item.uptime) : null,
        feedScore: item.feedScore || 1,
        sources: [item.source],
        verified: false,
        verifiedIp: null,
        verifiedLoc: null,
        lastTestedAt: null
      });
    }
  }

  const jobs = [];

  if (protocolFilter === "all" || protocolFilter === "socks5") {
    jobs.push(
      fetchJsonWithFallback(FEEDS.proxiflySocks5)
        .then((list) => {
          if (!Array.isArray(list)) return;
          for (const row of list) {
            if (!row || String(row.protocol).toLowerCase() !== "socks5") continue;
            upsert({
              host: row.ip,
              port: row.port,
              protocol: "socks5",
              country: row.geolocation?.country,
              city: row.geolocation?.city,
              anonymity: normalizeAnonymity(row.anonymity),
              feedScore: Number(row.score) || 1,
              source: "proxifly"
            });
          }
        })
        .catch((err) => errors.push(`Proxifly SOCKS5: ${err?.message || err}`))
    );
  }

  if (protocolFilter === "all" || protocolFilter === "https") {
    jobs.push(
      fetchJsonWithFallback(FEEDS.proxiflyHttps)
        .then((list) => {
          if (!Array.isArray(list)) return;
          for (const row of list) {
            if (!row || String(row.protocol).toLowerCase() !== "https" || row.https === false) continue;
            upsert({
              host: row.ip,
              port: row.port,
              protocol: "https",
              country: row.geolocation?.country,
              city: row.geolocation?.city,
              anonymity: normalizeAnonymity(row.anonymity),
              feedScore: Number(row.score) || 1,
              source: "proxifly"
            });
          }
        })
        .catch((err) => errors.push(`Proxifly HTTPS: ${err?.message || err}`))
    );
  }

  jobs.push(
    fetchJsonWithFallback(FEEDS.vakhovAll)
      .then((list) => {
        if (!Array.isArray(list)) return;
        for (const row of list) {
          if (!row) continue;
          const isSocks5 = String(row.socks5) === "1";
          const isHttps = String(row.ssl) === "1";
          if (!isSocks5 && !isHttps) continue;

          const up = Number(row.checks_up) || 0;
          const down = Number(row.checks_down) || 0;
          const total = up + down;
          const uptime = total > 0 ? (up / total) * 100 : null;
          const delay = Number(row.delay) > 0 ? Number(row.delay) : null;
          const anonymity = normalizeAnonymity(row.anon);

          if (isSocks5) {
            upsert({
              host: row.ip,
              port: row.port,
              protocol: "socks5",
              country: row.country_code,
              city: row.city,
              anonymity,
              latencyMs: delay,
              uptime,
              feedScore: uptime && uptime >= 80 ? 3 : 1,
              source: "vakhov"
            });
          }
          if (isHttps) {
            upsert({
              host: row.ip,
              port: row.port,
              protocol: "https",
              country: row.country_code,
              city: row.city,
              anonymity,
              latencyMs: delay,
              uptime,
              feedScore: uptime && uptime >= 80 ? 3 : 1,
              source: "vakhov"
            });
          }
        }
      })
      .catch((err) => errors.push(`Vakhov: ${err?.message || err}`))
  );

  await Promise.all(jobs);

  const proxies = Array.from(map.values())
    .map((entry) => ({ ...entry, rankScore: computeRankScore(entry) }))
    .sort((a, b) => {
      if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
      return (a.latencyMs ?? 99999) - (b.latencyMs ?? 99999);
    })
    .slice(0, maxResults);

  return {
    ok: proxies.length > 0 || errors.length === 0,
    proxies,
    totalFound: proxies.length,
    scrapedAt: Date.now(),
    errors
  };
}
