import {
  DEFAULT_REGION_CODES,
  REGION_CATALOG,
  formatProxyDirective,
  hostMatches,
  isLoopbackHost,
  isValidIpv4,
  isValidProxyHost,
  normalizeHost,
  normalizeProtocol,
  normalizeSites,
  sanitizeRegions
} from "./lib/regions.js";
import { scrapeFreeProxies } from "./lib/scraper.js";
import {
  DEFAULT_LOCAL_SYNC_URL,
  clearBypassIp,
  syncBypassIp
} from "./lib/xprivacySync.js";

const ALARM_NAME = "sitetunnel-reapply";

// Infrastructure hosts that must NEVER be proxied via a free proxy
const INFRA_DIRECT_HOSTS = [
  "cdn.jsdelivr.net",
  "raw.githubusercontent.com",
  "api.cloudflare.com"
];

// SVG Icon Paths (viewBox="0 0 16 16")
const ICON_PATH_DEFAULT =
  "M5.5 13h4c.83 0 1.5-.67 1.5-1.5v-9A1.5 1.5 0 0 0 9.5 1h-4A1.5 1.5 0 0 0 4 2.5v9c0 .83.67 1.5 1.5 1.5m.65-8.85A.5.5 0 0 1 6.5 4h2a.5.5 0 1 1 0 1h-2a.5.5 0 0 1-.5-.5.5.5 0 0 1 .15-.35m0 4A.5.5 0 0 1 6.5 8h2a.5.5 0 1 1 0 1h-2a.5.5 0 0 1-.5-.5.5.5 0 0 1 .15-.35m0 2A.5.5 0 0 1 6.5 10h2a.5.5 0 1 1 0 1h-2a.5.5 0 0 1-.35-.85m7.82 4.17-1.5-4A.5.5 0 0 0 12 10v1.5A2.5 2.5 0 0 1 9.5 14h-4A2.5 2.5 0 0 1 3 11.5V10a.5.5 0 0 0-.47.32l-1.5 4q-.05.12-.03.24a.5.5 0 0 0 .5.44h12a.5.5 0 0 0 .41-.22.5.5 0 0 0 .06-.46";
const ICON_PATH_CONNECTED =
  "M10 8h.5a.5.5 0 1 0 0-1H10V5.5A2.5 2.5 0 0 0 9.5 4h1a.5.5 0 1 0 0-1h-1a.5.5 0 0 0-.5.5v.01A2.5 2.5 0 0 0 7.5 3H7v-.5A1.5 1.5 0 0 1 8.5 1h3A1.5 1.5 0 0 1 13 2.5v6c0 .83-.67 1.5-1.5 1.5H10zm4 .41.97 2.93a.5.5 0 0 1-.07.45.5.5 0 0 1-.4.21h-3.25l-.33-.97V11h.58A2.5 2.5 0 0 0 14 8.5zm-4 3 .98 2.93a.5.5 0 0 1-.07.45.5.5 0 0 1-.4.21h-9a.5.5 0 0 1-.5-.42 1 1 0 0 1 .02-.24L2 11.42v.08A2.5 2.5 0 0 0 4.5 14h3a2.5 2.5 0 0 0 2.5-2.5zM7.5 13h-3A1.5 1.5 0 0 1 3 11.5v-6A1.5 1.5 0 0 1 4.5 4h3A1.5 1.5 0 0 1 9 5.5v6c0 .83-.67 1.5-1.5 1.5m-2-7a.5.5 0 1 0 0 1h1a.5.5 0 1 0 0-1zm0 4a.5.5 0 1 0 0 1h1a.5.5 0 1 0 0-1z";

const imageBitmapCache = {};
let currentSystemIsDark = true;

// Runtime caches (always backed by chrome.storage.session / chrome.storage.local)
const routedTabUrls = new Map(); // tabId -> { url, site }
const tabDiscoveredDomains = new Map(); // tabId -> Set<hostname>
const nonRoutedTabHosts = new Map(); // tabId -> hostname
let cachedSettings = null;
let pacUpdateTimer = null;
let currentBadgeStatus = "normal"; // "normal" | "connecting" | "down" | "leak"
let proxyFailureStartTime = null;
let proxyIsCurrentlyDown = false;
let autoConnectInFlight = false;
let disconnectInFlight = false;
let benchmarkInFlight = false;

function getRenderedImageData(isConnected, isDark) {
  const cacheKey = (isConnected ? "conn" : "def") + "_" + (isDark ? "dark" : "light");
  if (imageBitmapCache[cacheKey]) return imageBitmapCache[cacheKey];

  const pathString = isConnected ? ICON_PATH_CONNECTED : ICON_PATH_DEFAULT;
  const iconColor = isConnected ? (isDark ? "#F38020" : "#D96509") : (isDark ? "#F4F4F5" : "#18181B");
  const result = {};

  for (const size of [16, 32, 48, 128]) {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = iconColor;
    ctx.save();
    ctx.scale(size / 16, size / 16);
    ctx.fill(new Path2D(pathString));
    ctx.restore();
    result[size] = ctx.getImageData(0, 0, size, size);
  }

  imageBitmapCache[cacheKey] = result;
  return result;
}

// ---------- Settings & Storage ----------

const DEFAULT_SETTINGS = {
  active: false,
  // Primary connection profile: "proxy" (Free/Custom HTTPS or SOCKS5) | "warp" (Cloudflare WARP Local Proxy)
  connectionMode: "proxy",
  // Active remote proxy endpoint (STRICTLY socks5 or https — never plain http)
  proxyHost: "",
  proxyPort: 1080,
  proxyProtocol: "socks5",
  proxyCountry: "",
  proxyCountryName: "",
  proxyCity: "",
  proxyLatencyMs: null,
  // Optional Cloudflare WARP Local Proxy settings
  warpHost: "127.0.0.1",
  warpPort: 40000,
  warpProtocol: "socks5",
  // Routing & safety defaults (Include-only, no auto-connect, auto-disconnect on last tab close)
  mode: "include",
  sites: [],
  tabRouting: true,
  fallbackPolicy: "fail-closed",
  webrtcProtection: true,
  autoConnect: false,
  autoDisconnectOnLastTabClose: true,
  checkRankOnConnect: true,
  autoSwitchOnLowRank: false,
  proxyRankScore: null,
  lastRankCheck: null,
  // Scraper preferences
  selectedRegions: [...DEFAULT_REGION_CODES],
  scraperProtocolFilter: "all", // "all" (socks5+https) | "socks5" | "https"
  scrapedProxies: [],
  lastScrapedAt: null,
  // Per-site learned subresource cache (ONLY activated while a tab for that site is open)
  siteLearnedDomains: {},
  // xPrivacyGuard exclude IP sync
  xpgLocalSyncEnabled: true,
  xpgLocalSyncUrl: DEFAULT_LOCAL_SYNC_URL,
  xpgLocalSyncToken: "",
  cfSyncEnabled: false,
  cfAccountId: "",
  cfApiToken: "",
  lastSyncedBypassIp: "",
  lastBypassSyncStatus: null,
  // Metadata
  connectedAt: null,
  lastTestResult: null,
  previousProxyConfig: null,
  hasPreviousProxyConfig: false
};

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const proxyProto = normalizeProtocol(stored.proxyProtocol) || "socks5";
  const warpProto = normalizeProtocol(stored.warpProtocol) || "socks5";
  const connMode = stored.connectionMode === "warp" ? "warp" : "proxy";
  const routeMode = stored.mode === "exclude" ? "exclude" : "include"; // Default: include

  return {
    active: Boolean(stored.active),
    connectionMode: connMode,
    proxyHost: typeof stored.proxyHost === "string" ? stored.proxyHost.trim() : "",
    proxyPort:
      Number.isInteger(Number(stored.proxyPort)) && Number(stored.proxyPort) >= 1 && Number(stored.proxyPort) <= 65535
        ? Number(stored.proxyPort)
        : 1080,
    proxyProtocol: proxyProto,
    proxyCountry: typeof stored.proxyCountry === "string" ? stored.proxyCountry : "",
    proxyCountryName: typeof stored.proxyCountryName === "string" ? stored.proxyCountryName : "",
    proxyCity: typeof stored.proxyCity === "string" ? stored.proxyCity : "",
    proxyLatencyMs: Number.isFinite(Number(stored.proxyLatencyMs)) ? Number(stored.proxyLatencyMs) : null,
    warpHost: typeof stored.warpHost === "string" && stored.warpHost.trim() ? stored.warpHost.trim() : "127.0.0.1",
    warpPort:
      Number.isInteger(Number(stored.warpPort)) && Number(stored.warpPort) >= 1 && Number(stored.warpPort) <= 65535
        ? Number(stored.warpPort)
        : 40000,
    warpProtocol: warpProto,
    mode: routeMode,
    sites: normalizeSites(stored.sites || []),
    tabRouting: typeof stored.tabRouting === "boolean" ? stored.tabRouting : true,
    fallbackPolicy: stored.fallbackPolicy === "direct" ? "direct" : "fail-closed",
    webrtcProtection: typeof stored.webrtcProtection === "boolean" ? stored.webrtcProtection : true,
    autoConnect: typeof stored.autoConnect === "boolean" ? stored.autoConnect : false,
    autoDisconnectOnLastTabClose:
      typeof stored.autoDisconnectOnLastTabClose === "boolean" ? stored.autoDisconnectOnLastTabClose : true,
    checkRankOnConnect: typeof stored.checkRankOnConnect === "boolean" ? stored.checkRankOnConnect : true,
    autoSwitchOnLowRank: Boolean(stored.autoSwitchOnLowRank),
    proxyRankScore: Number.isFinite(Number(stored.proxyRankScore)) ? Number(stored.proxyRankScore) : null,
    lastRankCheck: stored.lastRankCheck || null,
    selectedRegions: sanitizeRegions(stored.selectedRegions),
    scraperProtocolFilter: ["all", "socks5", "https"].includes(stored.scraperProtocolFilter)
      ? stored.scraperProtocolFilter
      : "all",
    scrapedProxies: Array.isArray(stored.scrapedProxies) ? stored.scrapedProxies : [],
    lastScrapedAt: stored.lastScrapedAt || null,
    siteLearnedDomains:
      stored.siteLearnedDomains && typeof stored.siteLearnedDomains === "object" ? stored.siteLearnedDomains : {},
    xpgLocalSyncEnabled:
      typeof stored.xpgLocalSyncEnabled === "boolean" ? stored.xpgLocalSyncEnabled : true,
    xpgLocalSyncUrl:
      typeof stored.xpgLocalSyncUrl === "string" && stored.xpgLocalSyncUrl.trim()
        ? stored.xpgLocalSyncUrl.trim()
        : DEFAULT_LOCAL_SYNC_URL,
    xpgLocalSyncToken: typeof stored.xpgLocalSyncToken === "string" ? stored.xpgLocalSyncToken : "",
    cfSyncEnabled: Boolean(stored.cfSyncEnabled),
    cfAccountId: typeof stored.cfAccountId === "string" ? stored.cfAccountId : "",
    cfApiToken: typeof stored.cfApiToken === "string" ? stored.cfApiToken : "",
    lastSyncedBypassIp: typeof stored.lastSyncedBypassIp === "string" ? stored.lastSyncedBypassIp : "",
    lastBypassSyncStatus: stored.lastBypassSyncStatus || null,
    connectedAt: stored.connectedAt || null,
    lastTestResult: stored.lastTestResult || null,
    previousProxyConfig: stored.previousProxyConfig || null,
    hasPreviousProxyConfig: Boolean(stored.hasPreviousProxyConfig)
  };
}

async function refreshCachedSettings() {
  try {
    cachedSettings = await getSettings();
  } catch (_) {}
  return cachedSettings;
}

function getActiveEndpoint(config) {
  if (config.connectionMode === "warp") {
    return {
      mode: "warp",
      protocol: normalizeProtocol(config.warpProtocol) || "socks5",
      host: config.warpHost || "127.0.0.1",
      port: config.warpPort || 40000,
      label: `Cloudflare WARP (${config.warpHost || "127.0.0.1"}:${config.warpPort || 40000})`
    };
  }
  return {
    mode: "proxy",
    protocol: normalizeProtocol(config.proxyProtocol) || "socks5",
    host: config.proxyHost || "",
    port: config.proxyPort || 1080,
    country: config.proxyCountry || "",
    label: config.proxyHost
      ? `${(config.proxyProtocol || "socks5").toUpperCase()} ${config.proxyHost}:${config.proxyPort}`
      : "No proxy selected"
  };
}

// ---------- Session State Persistence (MV3 SW-safe) ----------

async function getSessionFlags() {
  try {
    const s = await chrome.storage.session.get([
      "hadRoutedTabSinceConnect",
      "tabDiscoveredDomainsObj"
    ]);
    return {
      hadRoutedTabSinceConnect: Boolean(s.hadRoutedTabSinceConnect),
      tabDiscoveredDomainsObj:
        s.tabDiscoveredDomainsObj && typeof s.tabDiscoveredDomainsObj === "object"
          ? s.tabDiscoveredDomainsObj
          : {}
    };
  } catch (_) {
    return { hadRoutedTabSinceConnect: false, tabDiscoveredDomainsObj: {} };
  }
}

async function setHadRoutedTab(value) {
  try {
    await chrome.storage.session.set({ hadRoutedTabSinceConnect: Boolean(value) });
  } catch (_) {}
}

async function persistTabDiscoveredDomains() {
  try {
    const obj = {};
    for (const [tabId, set] of tabDiscoveredDomains.entries()) {
      if (set && set.size > 0) {
        obj[String(tabId)] = Array.from(set).slice(0, 80);
      }
    }
    await chrome.storage.session.set({ tabDiscoveredDomainsObj: obj });
  } catch (_) {}
}

async function hydrateSessionDomains() {
  const { tabDiscoveredDomainsObj } = await getSessionFlags();
  tabDiscoveredDomains.clear();
  for (const [k, list] of Object.entries(tabDiscoveredDomainsObj)) {
    const tabId = Number(k);
    if (Number.isInteger(tabId) && Array.isArray(list)) {
      tabDiscoveredDomains.set(tabId, new Set(list));
    }
  }
}

// ---------- Domain & Tab Matching ----------

function getMatchedSite(host, sites) {
  if (!host) return null;
  const h = normalizeHost(host);
  if (!h) return null;
  const list = Array.isArray(sites) ? sites : [];
  for (const domain of list) {
    if (hostMatches(h, domain)) return domain;
  }
  return null;
}

function isUrlRouted(url, sites, mode) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname || !parsed.hostname.includes(".")) {
      return false;
    }
    const matched = Boolean(getMatchedSite(parsed.hostname, sites));
    return mode === "include" ? matched : !matched;
  } catch (_) {
    return false;
  }
}

function getMatchedSiteForUrl(url, sites) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname || !parsed.hostname.includes(".")) {
      return null;
    }
    return getMatchedSite(parsed.hostname, sites);
  } catch (_) {
    return null;
  }
}

function isProtectedNonRoutedHost(host, sites) {
  if (!host) return true;
  if (isLoopbackHost(host) || host.endsWith(".local")) return true;
  if (INFRA_DIRECT_HOSTS.some((d) => hostMatches(host, d))) return true;
  // Never add a host that is the primary domain of another open NON-routed tab
  for (const otherHost of nonRoutedTabHosts.values()) {
    if (otherHost && hostMatches(host, otherHost) && !getMatchedSite(host, sites)) {
      return true;
    }
  }
  return false;
}

/**
 * Re-scans ALL open Chrome tabs across ALL windows so tab counts & isolation are 100% accurate
 * even after MV3 service worker restarts.
 */
async function syncOpenTabsState(settings) {
  const allTabs = await chrome.tabs.query({});
  const activeTabIds = new Set();
  routedTabUrls.clear();
  nonRoutedTabHosts.clear();

  for (const tab of allTabs) {
    if (!tab || typeof tab.id !== "number" || tab.id < 0) continue;
    activeTabIds.add(tab.id);
    if (!tab.url) continue;

    let parsed = null;
    try {
      parsed = new URL(tab.url);
    } catch (_) {}
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) continue;

    const host = normalizeHost(parsed.hostname);
    if (!host) continue;

    const matchedSite = getMatchedSite(host, settings.sites);
    const routed = settings.mode === "include" ? Boolean(matchedSite) : !matchedSite;

    if (routed) {
      routedTabUrls.set(tab.id, { url: tab.url, site: matchedSite || host });
    } else {
      nonRoutedTabHosts.set(tab.id, host);
    }
  }

  // Purge discovered subresource domains for closed or non-routed tabs
  for (const tabId of Array.from(tabDiscoveredDomains.keys())) {
    if (!activeTabIds.has(tabId) || !routedTabUrls.has(tabId)) {
      tabDiscoveredDomains.delete(tabId);
    }
  }
  await persistTabDiscoveredDomains();

  if (settings.active && routedTabUrls.size > 0) {
    await setHadRoutedTab(true);
  }

  return {
    routedTabCount: routedTabUrls.size,
    openSites: Array.from(new Set(Array.from(routedTabUrls.values()).map((v) => v.site)))
  };
}

function getActiveTabSubresourceDomains(settings) {
  if (!settings.tabRouting || settings.mode !== "include") return [];
  if (routedTabUrls.size === 0) return [];

  const combined = new Set();

  // 1. Live subresources discovered in currently open routed tabs
  for (const [tabId, domainSet] of tabDiscoveredDomains.entries()) {
    if (!routedTabUrls.has(tabId) || !domainSet) continue;
    for (const d of domainSet) {
      if (!isProtectedNonRoutedHost(d, settings.sites)) {
        combined.add(d);
      }
    }
  }

  // 2. Previously learned subresources ONLY for listed sites that are CURRENTLY open in a tab
  const learnedMap = settings.siteLearnedDomains || {};
  for (const info of routedTabUrls.values()) {
    const learned = learnedMap[info.site];
    if (Array.isArray(learned)) {
      for (const d of learned) {
        if (!isProtectedNonRoutedHost(d, settings.sites)) {
          combined.add(d);
        }
      }
    }
  }

  return Array.from(combined);
}

// ---------- PAC Script Builder (STRICT: NO global active-tab leak, NO plain HTTP) ----------

function buildPacScript(config, options = {}) {
  const includeTestTrace = Boolean(options.includeTestTrace);
  const customEndpoint = options.customEndpoint || null;
  const dynamicDomains = Array.isArray(options.dynamicDomains) ? options.dynamicDomains : [];

  const ep = customEndpoint || getActiveEndpoint(config);
  const proxyDirective = formatProxyDirective(ep.protocol, ep.host, ep.port);

  const fallbackPolicy = config.fallbackPolicy === "direct" ? "direct" : "fail-closed";
  const routedReturn =
    fallbackPolicy === "fail-closed"
      ? `${proxyDirective}; PROXY 127.0.0.1:9`
      : `${proxyDirective}; DIRECT`;
  const unroutedReturn = "DIRECT";

  // Diagnostic-only PAC (used for benchmarking/testing a single proxy without affecting other tabs)
  if (includeTestTrace) {
    return (
      "function FindProxyForURL(url, host) {\n" +
      "  if (!host) return 'DIRECT';\n" +
      "  host = String(host).toLowerCase();\n" +
      "  if (host === 'www.cloudflare.com' || host === 'cloudflare.com') {\n" +
      `    return ${JSON.stringify(proxyDirective + "; PROXY 127.0.0.1:9")};\n` +
      "  }\n" +
      "  return 'DIRECT';\n" +
      "}"
    );
  }

  const mode = config.mode === "exclude" ? "exclude" : "include";
  const baseSites = normalizeSites(config.sites || []);
  const extraSites = mode === "include" ? normalizeSites(dynamicDomains) : [];
  const allSites = Array.from(new Set([...baseSites, ...extraSites]));

  let script = "function FindProxyForURL(url, host) {\n";
  script += "  if (!host) return 'DIRECT';\n";
  script += "  host = String(host).toLowerCase();\n";
  script += "  if (host.length > 0 && host.charAt(host.length - 1) === '.') host = host.substring(0, host.length - 1);\n\n";

  // Always keep localhost, private LAN, and extension infrastructure direct
  script +=
    "  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || " +
    "host.indexOf('192.168.') === 0 || host.indexOf('10.') === 0 || " +
    "(host.length > 6 && host.indexOf('.local', host.length - 6) !== -1)) return 'DIRECT';\n";

  // Never route proxy list feeds or Cloudflare API through a free proxy
  script += `  var infra = ${JSON.stringify(INFRA_DIRECT_HOSTS)};\n`;
  script += "  for (var k = 0; k < infra.length; k++) {\n";
  script += "    if (host === infra[k] || host.indexOf('.' + infra[k], host.length - infra[k].length - 1) !== -1) return 'DIRECT';\n";
  script += "  }\n\n";

  // In Include-Only mode, if no domains are listed, everything stays DIRECT
  if (mode === "include" && allSites.length === 0) {
    script += "  return 'DIRECT';\n}";
    return script;
  }

  script += `  var sites = ${JSON.stringify(allSites)};\n`;
  script += "  var matched = false;\n";
  script += "  for (var i = 0; i < sites.length; i++) {\n";
  script += "    var s = sites[i];\n";
  script +=
    "    if (host === s || host === 'www.' + s || (host.length > s.length && host.indexOf('.' + s, host.length - s.length - 1) !== -1)) {\n";
  script += "      matched = true;\n";
  script += "      break;\n";
  script += "    }\n";
  script += "  }\n\n";

  if (mode === "include") {
    script += `  return matched ? ${JSON.stringify(routedReturn)} : ${JSON.stringify(unroutedReturn)};\n`;
  } else {
    script += `  return matched ? ${JSON.stringify(unroutedReturn)} : ${JSON.stringify(routedReturn)};\n`;
  }
  script += "}";
  return script;
}

async function applyProxySettings(config, options = {}) {
  const setting = await chrome.proxy.settings.get({ incognito: false });
  if (
    setting.levelOfControl === "controlled_by_other_extensions" ||
    setting.levelOfControl === "not_controllable"
  ) {
    throw new Error("Another extension or browser policy controls Chrome proxy settings.");
  }

  const opts = { ...options };
  if (!opts.includeTestTrace && !Array.isArray(opts.dynamicDomains)) {
    opts.dynamicDomains = getActiveTabSubresourceDomains(config);
  }

  const pacData = buildPacScript(config, opts);
  await chrome.proxy.settings.set({
    value: { mode: "pac_script", pacScript: { data: pacData } },
    scope: "regular"
  });
}

function schedulePacUpdate(delay = 150) {
  if (pacUpdateTimer) clearTimeout(pacUpdateTimer);
  pacUpdateTimer = setTimeout(async () => {
    pacUpdateTimer = null;
    try {
      const stored = await getSettings();
      if (stored.active) {
        await applyProxySettings(stored);
      }
    } catch (err) {
      console.warn("SiteTunnel: Scheduled PAC update failed:", err);
    }
  }, delay);
}

// ---------- WebRTC Protection ----------

async function enableWebRtcLeakProtection() {
  try {
    if (chrome.privacy?.network?.webRTCIPHandlingPolicy) {
      await chrome.privacy.network.webRTCIPHandlingPolicy.set({
        value: "disable_non_proxied_udp"
      });
    }
  } catch (_) {}
}

async function disableWebRtcLeakProtection() {
  try {
    if (chrome.privacy?.network?.webRTCIPHandlingPolicy) {
      await chrome.privacy.network.webRTCIPHandlingPolicy.clear({});
    }
  } catch (_) {}
}

// ---------- Connect / Disconnect Lifecycle ----------

// Checks the selected proxy's current standing in the live feeds ONCE on connect (never polls continuously)
async function checkProxyRankOnConnect(config) {
  if (config.connectionMode !== "proxy" || config.checkRankOnConnect === false) {
    return null;
  }
  const ep = getActiveEndpoint(config);
  if (!ep.host || isLoopbackHost(ep.host)) return null;

  try {
    const scraped = await scrapeFreeProxies({
      regions: config.selectedRegions,
      protocolFilter: config.scraperProtocolFilter
    });
    if (!scraped || !Array.isArray(scraped.proxies) || scraped.proxies.length === 0) {
      return {
        status: "skipped",
        message: "Live feeds temporarily unavailable during connect rank check.",
        checkedAt: Date.now()
      };
    }

    await chrome.storage.local.set({
      scrapedProxies: scraped.proxies,
      lastScrapedAt: scraped.scrapedAt
    });

    const targetId = `${ep.protocol}://${ep.host}:${ep.port}`;
    const idx = scraped.proxies.findIndex((p) => p.id === targetId);
    const prevRank = typeof config.proxyRankScore === "number" ? config.proxyRankScore : null;

    if (idx === -1) {
      return {
        status: "missing",
        previousRank: prevRank,
        currentRank: null,
        uptime: null,
        position: null,
        total: scraped.proxies.length,
        topCandidate: scraped.proxies[0] || null,
        message: "Proxy dropped off live feeds — consider switching to a fresher endpoint.",
        checkedAt: Date.now()
      };
    }

    const match = scraped.proxies[idx];
    const currentRank = typeof match.rankScore === "number" ? match.rankScore : null;
    const uptime = typeof match.uptime === "number" ? match.uptime : null;
    const rankDropped =
      (currentRank !== null && currentRank < 45) ||
      (prevRank !== null && currentRank !== null && currentRank <= prevRank - 15) ||
      (uptime !== null && uptime < 65);

    if (rankDropped) {
      const rankDiff = prevRank !== null && currentRank !== null ? ` (${prevRank} → ${currentRank})` : ` (score ${currentRank})`;
      const upStr = uptime !== null ? `, ${uptime}% uptime` : "";
      return {
        status: "degraded",
        previousRank: prevRank,
        currentRank,
        uptime,
        position: idx + 1,
        total: scraped.proxies.length,
        topCandidate: scraped.proxies[0] || null,
        message: `Proxy rank dropped${rankDiff}${upStr} — consider switching.`,
        checkedAt: Date.now()
      };
    }

    return {
      status: "ok",
      previousRank: prevRank,
      currentRank,
      uptime,
      position: idx + 1,
      total: scraped.proxies.length,
      message: `Rank verified: #${idx + 1} of ${scraped.proxies.length} (score ${currentRank ?? "-"}${uptime !== null ? `, ${uptime}% uptime` : ""}).`,
      checkedAt: Date.now()
    };
  } catch (_) {
    return {
      status: "skipped",
      message: "Rank check skipped (feed timeout).",
      checkedAt: Date.now()
    };
  }
}

async function connect(customConfig = null) {
  const stored = await getSettings();
  const config = Object.assign({}, stored, customConfig || {});

  let ep = getActiveEndpoint(config);
  if (!ep.host || !isValidProxyHost(ep.host)) {
    throw new Error(
      config.connectionMode === "warp"
        ? "Invalid Cloudflare WARP local host."
        : "No secure proxy selected. Scrape a free proxy or enter an HTTPS/SOCKS5 endpoint first."
    );
  }
  if (!normalizeProtocol(ep.protocol)) {
    throw new Error("Only HTTPS and SOCKS5 proxies are permitted. Plain HTTP is blocked.");
  }

  // On-connect rank check (runs once per connect, never continuously)
  let rankCheck = null;
  if (config.connectionMode === "proxy" && config.checkRankOnConnect !== false) {
    rankCheck = await checkProxyRankOnConnect(config);
    if (
      rankCheck &&
      (rankCheck.status === "missing" || rankCheck.status === "degraded") &&
      config.autoSwitchOnLowRank &&
      rankCheck.topCandidate
    ) {
      const top = rankCheck.topCandidate;
      config.proxyHost = top.host;
      config.proxyPort = top.port;
      config.proxyProtocol = top.protocol;
      config.proxyCountry = top.country || "";
      config.proxyCountryName = top.countryName || "";
      config.proxyCity = top.city || "";
      config.proxyLatencyMs = top.latencyMs ?? null;
      config.proxyRankScore = top.rankScore ?? null;
      ep = getActiveEndpoint(config);
      rankCheck = {
        ...rankCheck,
        status: "auto_switched",
        autoSwitchedTo: top.id,
        message: `Auto-switched to top-ranked ${top.country} ${top.protocol.toUpperCase()} (${top.host}:${top.port}, score ${top.rankScore}).`
      };
    } else if (rankCheck && rankCheck.status === "ok" && typeof rankCheck.currentRank === "number") {
      config.proxyRankScore = rankCheck.currentRank;
    }
    if (rankCheck && "topCandidate" in rankCheck) {
      delete rankCheck.topCandidate;
    }
  }

  const setting = await chrome.proxy.settings.get({ incognito: false });
  if (
    setting.levelOfControl === "controlled_by_other_extensions" ||
    setting.levelOfControl === "not_controllable"
  ) {
    throw new Error("Another extension or browser policy controls Chrome proxy settings.");
  }

  if (!stored.hasPreviousProxyConfig) {
    await chrome.storage.local.set({
      previousProxyConfig: setting.value || null,
      hasPreviousProxyConfig: true
    });
  }

  // Sync xPrivacyGuard exclude IP BEFORE enabling Chrome PAC so proxy traffic bypasses Cloudflare Zero Trust
  let bypassSync = null;
  if (config.connectionMode === "proxy" && !isLoopbackHost(ep.host) && isValidIpv4(ep.host)) {
    bypassSync = await syncBypassIp(ep.host, config);
  } else {
    bypassSync = await clearBypassIp(config);
  }

  await setHadRoutedTab(false);
  await syncOpenTabsState({ ...config, active: true });
  await applyProxySettings(config, {});

  if (config.webrtcProtection) {
    await enableWebRtcLeakProtection();
  } else {
    await disableWebRtcLeakProtection();
  }

  await chrome.storage.local.set({
    active: true,
    connectionMode: config.connectionMode,
    proxyHost: config.proxyHost,
    proxyPort: config.proxyPort,
    proxyProtocol: config.proxyProtocol,
    proxyCountry: config.proxyCountry,
    proxyCountryName: config.proxyCountryName,
    proxyCity: config.proxyCity,
    proxyLatencyMs: config.proxyLatencyMs,
    warpHost: config.warpHost,
    warpPort: config.warpPort,
    warpProtocol: config.warpProtocol,
    fallbackPolicy: config.fallbackPolicy,
    sites: config.sites,
    mode: config.mode,
    webrtcProtection: config.webrtcProtection,
    tabRouting: config.tabRouting,
    autoConnect: config.autoConnect,
    autoDisconnectOnLastTabClose: config.autoDisconnectOnLastTabClose,
    proxyRankScore: config.proxyRankScore ?? null,
    lastRankCheck: rankCheck,
    connectedAt: Date.now()
  });

  proxyFailureStartTime = null;
  proxyIsCurrentlyDown = false;
  await setExtensionBadge("normal");
  await refreshCachedSettings();
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
  await updateAllTabIcons();

  return { ok: true, config, bypassSync, rankCheck };
}

async function disconnect(reason = "manual") {
  if (disconnectInFlight) return { ok: true, alreadyDisconnecting: true };
  disconnectInFlight = true;

  try {
    const stored = await getSettings();

    if (stored.hasPreviousProxyConfig && stored.previousProxyConfig) {
      try {
        await chrome.proxy.settings.set({ value: stored.previousProxyConfig, scope: "regular" });
      } catch (_) {
        await chrome.proxy.settings.clear({ scope: "regular" });
      }
    } else {
      await chrome.proxy.settings.clear({ scope: "regular" });
    }

    routedTabUrls.clear();
    tabDiscoveredDomains.clear();
    await persistTabDiscoveredDomains();
    await setHadRoutedTab(false);

    proxyFailureStartTime = null;
    proxyIsCurrentlyDown = false;
    await setExtensionBadge("normal");
    await disableWebRtcLeakProtection();

    // Always clear the active proxy IP from xPrivacyGuard exclude lists so no stale IPs remain
    const bypassSync = await clearBypassIp(stored);

    await chrome.storage.local.set({
      active: false,
      connectedAt: null,
      lastRankCheck: null,
      previousProxyConfig: null,
      hasPreviousProxyConfig: false
    });

    await refreshCachedSettings();
    await chrome.alarms.clear(ALARM_NAME);
    await updateAllTabIcons();

    return { ok: true, reason, bypassSync };
  } finally {
    disconnectInFlight = false;
  }
}

async function maybeAutoDisconnectAfterTabChange(settings) {
  if (!settings || !settings.active) return;
  if (!settings.autoDisconnectOnLastTabClose) return;
  if (settings.mode !== "include") return;

  const { routedTabCount } = await syncOpenTabsState(settings);
  const { hadRoutedTabSinceConnect } = await getSessionFlags();

  if (routedTabCount === 0 && hadRoutedTabSinceConnect) {
    await disconnect("last_routed_tab_closed");
  } else {
    // Still have other routed tabs open (or user hasn't opened one yet) — keep connected and refresh PAC
    schedulePacUpdate(120);
  }
}

async function maybeAutoConnectForUrl(url, settings) {
  if (!settings || settings.active || !settings.autoConnect || autoConnectInFlight) return;
  if (settings.mode !== "include") return;
  if (!isUrlRouted(url, settings.sites, settings.mode)) return;

  const ep = getActiveEndpoint(settings);
  if (!ep.host || !isValidProxyHost(ep.host)) return;

  autoConnectInFlight = true;
  try {
    await connect();
  } catch (err) {
    console.warn("SiteTunnel: Auto-connect failed:", err);
  } finally {
    autoConnectInFlight = false;
  }
}

// ---------- Live Proxy Testing & Benchmarking ----------

async function testEndpoint(endpoint, timeoutMs = 4500) {
  const stored = await getSettings();
  const before = await chrome.proxy.settings.get({ incognito: false });
  const start = Date.now();
  let result = null;

  try {
    await applyProxySettings(stored, {
      includeTestTrace: true,
      customEndpoint: endpoint
    });
    await new Promise((r) => setTimeout(r, 120));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch("https://www.cloudflare.com/cdn-cgi/trace?st=" + Date.now(), {
        cache: "no-store",
        signal: controller.signal
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();
      const latencyMs = Math.max(1, Date.now() - start);
      const trace = {};
      for (const line of text.split("\n")) {
        const idx = line.indexOf("=");
        if (idx > -1) trace[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }

      const isWarpOn = trace.warp === "on" || trace.warp === "plus" || trace.gateway === "on";
      result = {
        ok: true,
        latencyMs,
        ip: trace.ip || "unknown",
        loc: trace.loc || "unknown",
        colo: trace.colo || "unknown",
        warpActive: isWarpOn,
        warpStatus: trace.warp || "off",
        gatewayStatus: trace.gateway || "off",
        protocol: endpoint.protocol,
        host: endpoint.host,
        port: endpoint.port,
        mode: endpoint.mode || "proxy",
        ts: Date.now()
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    result = {
      ok: false,
      latencyMs: null,
      protocol: endpoint.protocol,
      host: endpoint.host,
      port: endpoint.port,
      mode: endpoint.mode || "proxy",
      error:
        msg.includes("abort") || msg.includes("timeout")
          ? `Timed out reaching ${endpoint.protocol.toUpperCase()} ${endpoint.host}:${endpoint.port}`
          : `Failed via ${endpoint.protocol.toUpperCase()} ${endpoint.host}:${endpoint.port} (${msg})`,
      ts: Date.now()
    };
  } finally {
    try {
      if (stored.active) {
        await applyProxySettings(stored, {});
      } else if (before && before.value) {
        await chrome.proxy.settings.set({ value: before.value, scope: "regular" });
      } else {
        await chrome.proxy.settings.clear({ scope: "regular" });
      }
    } catch (_) {}
  }

  return result;
}

async function benchmarkTopProxies(limit = 8, autoSelectFastest = true) {
  if (benchmarkInFlight) {
    return { ok: false, error: "A proxy benchmark is already running." };
  }
  benchmarkInFlight = true;

  try {
    const stored = await getSettings();
    let pool = Array.isArray(stored.scrapedProxies) ? [...stored.scrapedProxies] : [];
    if (pool.length === 0) {
      const scraped = await scrapeFreeProxies({
        regions: stored.selectedRegions,
        protocolFilter: stored.scraperProtocolFilter
      });
      pool = scraped.proxies;
    }

    const count = Math.min(Math.max(1, Number(limit) || 8), pool.length, 15);
    const tested = [];

    for (let i = 0; i < count; i++) {
      const p = pool[i];
      const res = await testEndpoint(
        { mode: "proxy", protocol: p.protocol, host: p.host, port: p.port },
        3500
      );
      const updated = {
        ...p,
        verified: Boolean(res.ok),
        latencyMs: res.ok ? res.latencyMs : null,
        verifiedIp: res.ok ? res.ip : null,
        verifiedLoc: res.ok ? res.loc : null,
        lastTestedAt: Date.now()
      };
      pool[i] = updated;
      tested.push(updated);
    }

    // Sort verified fastest-first, then untested by rankScore, then failed last
    pool.sort((a, b) => {
      if (a.verified && !b.verified) return -1;
      if (!a.verified && b.verified) return 1;
      if (a.verified && b.verified) return (a.latencyMs ?? 99999) - (b.latencyMs ?? 99999);
      const aFailed = a.lastTestedAt && !a.verified;
      const bFailed = b.lastTestedAt && !b.verified;
      if (aFailed && !bFailed) return 1;
      if (!aFailed && bFailed) return -1;
      return (b.rankScore || 0) - (a.rankScore || 0);
    });

    const working = pool.filter((p) => p.verified);
    const savePayload = { scrapedProxies: pool };

    let selected = null;
    if (autoSelectFastest && working.length > 0) {
      selected = working[0];
      savePayload.connectionMode = "proxy";
      savePayload.proxyHost = selected.host;
      savePayload.proxyPort = selected.port;
      savePayload.proxyProtocol = selected.protocol;
      savePayload.proxyCountry = selected.country;
      savePayload.proxyCountryName = selected.countryName;
      savePayload.proxyCity = selected.city || "";
      savePayload.proxyLatencyMs = selected.latencyMs;
    }

    await chrome.storage.local.set(savePayload);
    await refreshCachedSettings();

    // If currently connected in proxy mode and we auto-selected a new proxy, update bypass IP + PAC live
    if (stored.active && selected) {
      const fresh = await getSettings();
      await syncBypassIp(selected.host, fresh);
      await applyProxySettings(fresh, {});
      await updateAllTabIcons();
    }

    return {
      ok: true,
      testedCount: tested.length,
      workingCount: working.length,
      fastest: selected,
      proxies: pool
    };
  } finally {
    benchmarkInFlight = false;
  }
}

// ---------- Action Icons & Badges ----------

function safeActionSetIcon(details) {
  return new Promise((resolve) => {
    try {
      if (!chrome.action?.setIcon) return resolve(false);
      chrome.action.setIcon(details, () => resolve(!chrome.runtime.lastError));
    } catch (_) {
      resolve(false);
    }
  });
}

function safeActionSetTitle(details) {
  return new Promise((resolve) => {
    try {
      if (!chrome.action?.setTitle) return resolve(false);
      chrome.action.setTitle(details, () => resolve(!chrome.runtime.lastError));
    } catch (_) {
      resolve(false);
    }
  });
}

function safeGetTab(tabId) {
  return new Promise((resolve) => {
    try {
      if (!chrome.tabs?.get) return resolve(null);
      chrome.tabs.get(tabId, (tab) => resolve(chrome.runtime.lastError ? null : tab));
    } catch (_) {
      resolve(null);
    }
  });
}

async function setExtensionBadge(status) {
  if (!chrome.action) return;
  currentBadgeStatus = status;
  try {
    if (status === "leak") {
      await chrome.action.setBadgeText({ text: "LEAK" });
      await chrome.action.setBadgeBackgroundColor({ color: "#DC2626" });
    } else if (status === "down") {
      await chrome.action.setBadgeText({ text: "ERR" });
      await chrome.action.setBadgeBackgroundColor({ color: "#EF4444" });
    } else if (status === "connecting") {
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#F59E0B" });
    } else {
      await chrome.action.setBadgeText({ text: "" });
    }
  } catch (_) {}
}

function getTabRouteInfo(tabUrl, settings) {
  if (!settings?.active) {
    return { isConnected: false, title: "SiteTunnel: Disconnected" };
  }
  const ep = getActiveEndpoint(settings);
  if (tabUrl && isUrlRouted(tabUrl, settings.sites, settings.mode)) {
    return {
      isConnected: true,
      title: `SiteTunnel: Routed via ${ep.label}`
    };
  }
  return {
    isConnected: false,
    title: "SiteTunnel: Direct (not in include list)"
  };
}

async function updateTabActionIcon(tabId, tabUrl, settings, isDark) {
  if (!chrome.action) return;
  const info = getTabRouteInfo(tabUrl, settings);
  const imageData = getRenderedImageData(info.isConnected, isDark);
  if (tabId != null) {
    await safeActionSetIcon({ tabId, imageData });
    await safeActionSetTitle({ tabId, title: info.title });
  } else {
    await safeActionSetIcon({ imageData });
    await safeActionSetTitle({ title: info.title });
  }
}

async function updateAllTabIcons(forceDark) {
  try {
    const stored = await getSettings();
    let isDark = typeof forceDark === "boolean" ? forceDark : currentSystemIsDark;
    if (typeof isDark !== "boolean") {
      const theme = await chrome.storage.local.get(["last_known_is_dark"]);
      isDark = typeof theme.last_known_is_dark === "boolean" ? theme.last_known_is_dark : true;
    }
    currentSystemIsDark = isDark;

    const ep = getActiveEndpoint(stored);
    await safeActionSetIcon({ imageData: getRenderedImageData(stored.active, isDark) });
    await safeActionSetTitle({
      title: stored.active ? `SiteTunnel: Connected (${ep.label})` : "SiteTunnel: Disconnected"
    });

    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab && typeof tab.id === "number" && tab.id >= 0) {
        await updateTabActionIcon(tab.id, tab.url, stored, isDark);
      }
    }

    if (currentBadgeStatus !== "normal") {
      await setExtensionBadge(currentBadgeStatus);
    }
  } catch (_) {}
}

// ---------- Offscreen Theme Detection ----------

let creatingOffscreenPromise = null;
async function setupOffscreenDocument() {
  try {
    if (!chrome.offscreen) return;
    if (chrome.offscreen.hasDocument && (await chrome.offscreen.hasDocument())) return;
    if (creatingOffscreenPromise) {
      await creatingOffscreenPromise;
      return;
    }
    creatingOffscreenPromise = chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["MATCH_MEDIA"],
      justification: "Detect system dark or light mode for toolbar icon contrast"
    });
    await creatingOffscreenPromise;
  } catch (err) {
    if (!String(err).includes("already exists")) {
      console.warn("SiteTunnel: Offscreen setup error:", err);
    }
  } finally {
    creatingOffscreenPromise = null;
  }
}

// ---------- Tab & Subresource Listeners ----------

async function recordSubresourceHost(tabId, reqHost, settings) {
  if (!reqHost || isProtectedNonRoutedHost(reqHost, settings.sites)) return;
  let set = tabDiscoveredDomains.get(tabId);
  if (!set) {
    set = new Set();
    tabDiscoveredDomains.set(tabId, set);
  }
  if (!set.has(reqHost)) {
    set.add(reqHost);
    persistTabDiscoveredDomains();
    schedulePacUpdate(120);

    // Also remember under the tab's listed site (capped at 40 domains per site)
    const tabInfo = routedTabUrls.get(tabId);
    if (tabInfo?.site) {
      const map = { ...(settings.siteLearnedDomains || {}) };
      const existing = Array.isArray(map[tabInfo.site]) ? map[tabInfo.site] : [];
      if (!existing.includes(reqHost)) {
        map[tabInfo.site] = [...existing, reqHost].slice(-40);
        chrome.storage.local.set({ siteLearnedDomains: map }).catch(() => {});
        if (cachedSettings) cachedSettings.siteLearnedDomains = map;
      }
    }
  }
}

chrome.webNavigation?.onBeforeNavigate?.addListener(async (details) => {
  try {
    const stored = cachedSettings || (await getSettings());

    if (details.frameId === 0) {
      // Main frame navigation
      if (!stored.active && stored.autoConnect) {
        await maybeAutoConnectForUrl(details.url, stored);
        return;
      }
      if (!stored.active) return;

      const matchedSite = getMatchedSiteForUrl(details.url, stored.sites);
      const routed = stored.mode === "include" ? Boolean(matchedSite) : !matchedSite;

      if (routed) {
        routedTabUrls.set(details.tabId, { url: details.url, site: matchedSite || "" });
        await setHadRoutedTab(true);
        await applyProxySettings(stored, {});
      } else {
        routedTabUrls.delete(details.tabId);
        tabDiscoveredDomains.delete(details.tabId);
        await maybeAutoDisconnectAfterTabChange(stored);
      }
    } else if (stored.active && stored.tabRouting && routedTabUrls.has(details.tabId)) {
      // Subframe inside a routed tab — immediately capture its host before requests fire
      try {
        const host = normalizeHost(new URL(details.url).hostname);
        if (host) await recordSubresourceHost(details.tabId, host, stored);
      } catch (_) {}
    }
  } catch (_) {}
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const currentUrl = (tab && tab.url) || changeInfo.url;
  if (!currentUrl) return;

  try {
    const stored = cachedSettings || (await getSettings());

    if (changeInfo.url || changeInfo.status === "loading") {
      if (!stored.active && stored.autoConnect) {
        await maybeAutoConnectForUrl(currentUrl, stored);
      } else if (stored.active) {
        const matchedSite = getMatchedSiteForUrl(currentUrl, stored.sites);
        const routed = stored.mode === "include" ? Boolean(matchedSite) : !matchedSite;
        if (routed) {
          routedTabUrls.set(tabId, { url: currentUrl, site: matchedSite || "" });
          await setHadRoutedTab(true);
          schedulePacUpdate(120);
        } else {
          const wasRouted = routedTabUrls.has(tabId);
          routedTabUrls.delete(tabId);
          tabDiscoveredDomains.delete(tabId);
          if (wasRouted) {
            await maybeAutoDisconnectAfterTabChange(stored);
          }
        }
      }
    }

    if (changeInfo.status === "complete" || changeInfo.url) {
      await updateTabActionIcon(tabId, currentUrl, stored, currentSystemIsDark);
    }
  } catch (_) {}
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const stored = cachedSettings || (await getSettings());
    const tab = await safeGetTab(activeInfo.tabId);
    if (tab && tab.id != null) {
      await updateTabActionIcon(tab.id, tab.url, stored, currentSystemIsDark);
    }
  } catch (_) {}
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    routedTabUrls.delete(tabId);
    tabDiscoveredDomains.delete(tabId);
    nonRoutedTabHosts.delete(tabId);
    const stored = cachedSettings || (await getSettings());
    if (stored.active) {
      await maybeAutoDisconnectAfterTabChange(stored);
    }
  } catch (_) {}
});

chrome.webRequest?.onBeforeRequest?.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const settings = cachedSettings;
    if (!settings || !settings.active || !settings.tabRouting) return;
    if (settings.mode !== "include") return;

    let fromRoutedTab = routedTabUrls.has(details.tabId);
    if (!fromRoutedTab && details.initiator) {
      try {
        const initHost = normalizeHost(new URL(details.initiator).hostname);
        if (initHost && getMatchedSite(initHost, settings.sites)) {
          fromRoutedTab = true;
        }
      } catch (_) {}
    }

    if (!fromRoutedTab) return;

    try {
      const reqUrl = new URL(details.url);
      if (["http:", "https:", "ws:", "wss:"].includes(reqUrl.protocol) && reqUrl.hostname?.includes(".")) {
        const host = normalizeHost(reqUrl.hostname);
        if (host) {
          recordSubresourceHost(details.tabId, host, settings);
        }
      }
    } catch (_) {}
  },
  { urls: ["<all_urls>"] }
);

chrome.webRequest?.onCompleted?.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const settings = cachedSettings;
    if (!settings || !settings.active) return;
    if (routedTabUrls.has(details.tabId) && currentBadgeStatus !== "normal") {
      proxyFailureStartTime = null;
      proxyIsCurrentlyDown = false;
      setExtensionBadge("normal");
    }
  },
  { urls: ["<all_urls>"] }
);

chrome.proxy?.onProxyError?.addListener(async () => {
  try {
    const settings = cachedSettings || (await getSettings());
    if (!settings.active || routedTabUrls.size === 0) return;
    if (settings.fallbackPolicy === "direct") {
      await setExtensionBadge("leak");
      return;
    }
    if (!proxyFailureStartTime) proxyFailureStartTime = Date.now();
    const elapsed = Date.now() - proxyFailureStartTime;
    if (elapsed >= 20000) {
      proxyIsCurrentlyDown = true;
      await setExtensionBadge("down");
    } else {
      await setExtensionBadge("connecting");
    }
  } catch (_) {}
});

chrome.proxy?.settings?.onChange?.addListener(async (details) => {
  try {
    const settings = cachedSettings || (await getSettings());
    if (!settings.active) return;
    if (details.levelOfControl !== "controlled_by_this_extension") {
      await setExtensionBadge("leak");
    }
  } catch (_) {}
});

// ---------- Message Handler ----------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      const msgType = message?.type || message?.action;
      if (!message || !msgType) {
        sendResponse({ ok: false, error: "Missing message type." });
        return;
      }

      if (msgType === "updateIcon" || msgType === "THEME_CHANGED" || msgType === "UPDATE_THEME_ICON") {
        if (typeof message.isDarkMode === "boolean") {
          currentSystemIsDark = message.isDarkMode;
          await chrome.storage.local.set({ last_known_is_dark: message.isDarkMode });
          await updateAllTabIcons(message.isDarkMode);
        }
        sendResponse({ ok: true });
        return;
      }

      if (msgType === "GET_STATE") {
        const stored = await getSettings();
        await syncOpenTabsState(stored);
        const setting = await chrome.proxy.settings.get({ incognito: false });
        const { hadRoutedTabSinceConnect } = await getSessionFlags();
        const activeSubresources = getActiveTabSubresourceDomains(stored);

        sendResponse({
          ok: true,
          ...stored,
          regionsCatalog: REGION_CATALOG,
          routedTabCount: routedTabUrls.size,
          hadRoutedTabSinceConnect,
          discoveredCount: activeSubresources.length,
          levelOfControl: setting.levelOfControl,
          proxyIsCurrentlyDown,
          currentBadgeStatus,
          benchmarkInFlight
        });
        return;
      }

      if (msgType === "CONNECT") {
        const res = await connect(message.config || null);
        sendResponse(res);
        return;
      }

      if (msgType === "DISCONNECT") {
        const res = await disconnect("manual");
        sendResponse(res);
        return;
      }

      if (msgType === "SCRAPE_PROXIES") {
        const stored = await getSettings();
        const regions = sanitizeRegions(message.regions || stored.selectedRegions);
        const protocolFilter = ["all", "socks5", "https"].includes(message.protocolFilter)
          ? message.protocolFilter
          : stored.scraperProtocolFilter;

        const scraped = await scrapeFreeProxies({ regions, protocolFilter });
        const update = {
          selectedRegions: regions,
          scraperProtocolFilter: protocolFilter,
          scrapedProxies: scraped.proxies,
          lastScrapedAt: scraped.scrapedAt
        };

        // If user has no proxy selected yet, pre-select the top candidate
        if (!stored.proxyHost && scraped.proxies.length > 0) {
          const top = scraped.proxies[0];
          update.proxyHost = top.host;
          update.proxyPort = top.port;
          update.proxyProtocol = top.protocol;
          update.proxyCountry = top.country;
          update.proxyCountryName = top.countryName;
          update.proxyCity = top.city || "";
          update.proxyLatencyMs = top.latencyMs;
        }

        await chrome.storage.local.set(update);
        await refreshCachedSettings();
        sendResponse(scraped);
        return;
      }

      if (msgType === "BENCHMARK_PROXIES") {
        const res = await benchmarkTopProxies(
          message.limit || 8,
          message.autoSelectFastest !== false
        );
        sendResponse(res);
        return;
      }

      if (msgType === "SELECT_PROXY") {
        const proto = normalizeProtocol(message.protocol);
        if (!proto) {
          throw new Error("Only HTTPS and SOCKS5 proxies are allowed. Plain HTTP is blocked.");
        }
        const host = String(message.host || "").trim();
        const port = Number(message.port);
        if (!isValidProxyHost(host)) throw new Error("Invalid proxy host address.");
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error("Port must be between 1 and 65535.");
        }

        const stored = await getSettings();
        await chrome.storage.local.set({
          connectionMode: "proxy",
          proxyHost: host,
          proxyPort: port,
          proxyProtocol: proto,
          proxyCountry: message.country || "",
          proxyCountryName: message.countryName || "",
          proxyCity: message.city || "",
          proxyLatencyMs: Number.isFinite(Number(message.latencyMs)) ? Number(message.latencyMs) : null,
          proxyRankScore: Number.isFinite(Number(message.rankScore)) ? Number(message.rankScore) : null,
          lastRankCheck: null
        });

        await refreshCachedSettings();
        const fresh = await getSettings();
        let bypassSync = null;
        if (fresh.active) {
          bypassSync = await syncBypassIp(host, fresh);
          await applyProxySettings(fresh, {});
          await updateAllTabIcons();
        }
        sendResponse({ ok: true, stored: fresh, bypassSync });
        return;
      }

      if (msgType === "SET_CONNECTION_MODE") {
        const mode = message.connectionMode === "warp" ? "warp" : "proxy";
        await chrome.storage.local.set({ connectionMode: mode });
        await refreshCachedSettings();
        const fresh = await getSettings();
        if (fresh.active) {
          const ep = getActiveEndpoint(fresh);
          if (mode === "proxy" && isValidIpv4(ep.host) && !isLoopbackHost(ep.host)) {
            await syncBypassIp(ep.host, fresh);
          } else {
            await clearBypassIp(fresh);
          }
          await applyProxySettings(fresh, {});
          await updateAllTabIcons();
        }
        sendResponse({ ok: true, connectionMode: mode });
        return;
      }

      if (msgType === "TEST_ACTIVE_PROXY") {
        const stored = await getSettings();
        const ep = message.endpoint || getActiveEndpoint(stored);
        if (!ep.host || !isValidProxyHost(ep.host)) {
          throw new Error("No valid proxy endpoint configured to test.");
        }
        if (!normalizeProtocol(ep.protocol)) {
          throw new Error("Only HTTPS and SOCKS5 proxies can be tested.");
        }
        const res = await testEndpoint(ep, 5000);
        await chrome.storage.local.set({ lastTestResult: res });
        sendResponse(res);
        return;
      }

      if (msgType === "SAVE_WARP_CONFIG") {
        const host = typeof message.warpHost === "string" && message.warpHost.trim() ? message.warpHost.trim() : "127.0.0.1";
        const port = Number(message.warpPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error("Port must be between 1 and 65535.");
        }
        const protocol = normalizeProtocol(message.warpProtocol) || "socks5";
        await chrome.storage.local.set({
          warpHost: host,
          warpPort: port,
          warpProtocol: protocol
        });
        await refreshCachedSettings();
        const fresh = await getSettings();
        if (fresh.active && fresh.connectionMode === "warp") {
          await applyProxySettings(fresh, {});
        }
        sendResponse({ ok: true, stored: fresh });
        return;
      }

      if (msgType === "SAVE_SAFETY_SETTINGS") {
        const update = {};
        if (["fail-closed", "direct"].includes(message.fallbackPolicy)) {
          update.fallbackPolicy = message.fallbackPolicy;
        }
        if (typeof message.webrtcProtection === "boolean") {
          update.webrtcProtection = message.webrtcProtection;
        }
        if (typeof message.autoConnect === "boolean") {
          update.autoConnect = message.autoConnect;
        }
        if (typeof message.autoDisconnectOnLastTabClose === "boolean") {
          update.autoDisconnectOnLastTabClose = message.autoDisconnectOnLastTabClose;
        }
        if (typeof message.tabRouting === "boolean") {
          update.tabRouting = message.tabRouting;
        }
        if (typeof message.checkRankOnConnect === "boolean") {
          update.checkRankOnConnect = message.checkRankOnConnect;
        }
        if (typeof message.autoSwitchOnLowRank === "boolean") {
          update.autoSwitchOnLowRank = message.autoSwitchOnLowRank;
        }

        await chrome.storage.local.set(update);
        await refreshCachedSettings();
        const fresh = await getSettings();
        if (fresh.active) {
          await applyProxySettings(fresh, {});
          if (fresh.webrtcProtection) await enableWebRtcLeakProtection();
          else await disableWebRtcLeakProtection();
        }
        await updateAllTabIcons();
        sendResponse({ ok: true, stored: fresh });
        return;
      }

      if (msgType === "SAVE_RULES") {
        const sites = normalizeSites(message.sites);
        const mode = message.mode === "exclude" ? "exclude" : "include";
        const saveObj = { sites, mode };
        if (typeof message.tabRouting === "boolean") {
          saveObj.tabRouting = message.tabRouting;
        }
        await chrome.storage.local.set(saveObj);
        await refreshCachedSettings();
        const fresh = await getSettings();
        await syncOpenTabsState(fresh);
        if (fresh.active) {
          await applyProxySettings(fresh, {});
        }
        await updateAllTabIcons();
        sendResponse({ ok: true, sites, mode, tabRouting: fresh.tabRouting, active: fresh.active });
        return;
      }

      if (msgType === "SAVE_XPG_SYNC") {
        const update = {
          xpgLocalSyncEnabled: Boolean(message.xpgLocalSyncEnabled),
          xpgLocalSyncUrl:
            typeof message.xpgLocalSyncUrl === "string" && message.xpgLocalSyncUrl.trim()
              ? message.xpgLocalSyncUrl.trim()
              : DEFAULT_LOCAL_SYNC_URL,
          xpgLocalSyncToken: typeof message.xpgLocalSyncToken === "string" ? message.xpgLocalSyncToken.trim() : "",
          xpgChromeEnabled: Boolean(message.xpgChromeEnabled),
          xpgChromeExtId: typeof message.xpgChromeExtId === "string" ? message.xpgChromeExtId.trim() : "",
          cfSyncEnabled: Boolean(message.cfSyncEnabled),
          cfAccountId: typeof message.cfAccountId === "string" ? message.cfAccountId.trim() : "",
          cfApiToken: typeof message.cfApiToken === "string" ? message.cfApiToken.trim() : ""
        };
        await chrome.storage.local.set(update);
        await refreshCachedSettings();
        const fresh = await getSettings();
        sendResponse({ ok: true, stored: fresh });
        return;
      }

      if (msgType === "CLEAR_SUBRESOURCE_CACHE") {
        tabDiscoveredDomains.clear();
        await chrome.storage.session.remove(["tabDiscoveredDomains"]).catch(() => {});
        const fresh = await getSettings();
        if (fresh.active) await applyProxySettings(fresh, {});
        sendResponse({ ok: true });
        return;
      }

      if (msgType === "SYNC_XPG_NOW") {
        const fresh = await getSettings();
        const ep = getActiveEndpoint(fresh);
        const targetIp =
          fresh.active && fresh.connectionMode === "proxy" && isValidIpv4(ep.host) && !isLoopbackHost(ep.host)
            ? ep.host
            : "";
        const res = await syncBypassIp(targetIp, fresh);
        sendResponse({ ok: true, bypassSync: res });
        return;
      }

      if (msgType === "CLEAR_XPG_NOW") {
        const fresh = await getSettings();
        const res = await clearBypassIp(fresh);
        sendResponse({ ok: true, bypassSync: res });
        return;
      }

      sendResponse({ ok: false, error: `Unknown message type: ${msgType}` });
    } catch (err) {
      sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
    }
  })();

  return true;
});

// ---------- Periodic Alarm ----------

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_NAME) return;
  try {
    const stored = await getSettings();
    if (!stored.active) return;

    await syncOpenTabsState(stored);
    await maybeAutoDisconnectAfterTabChange(stored);

    const after = await getSettings();
    if (!after.active) return;

    await applyProxySettings(after, {});

    const currentSetting = await chrome.proxy.settings.get({ incognito: false });
    if (currentSetting.levelOfControl !== "controlled_by_this_extension") {
      await setExtensionBadge("leak");
    }
  } catch (_) {}
});

// ---------- Initialization & Startup ----------

(async () => {
  try {
    await hydrateSessionDomains();
    const stored = await refreshCachedSettings();
    await syncOpenTabsState(stored);
    const theme = await chrome.storage.local.get(["last_known_is_dark"]);
    currentSystemIsDark = typeof theme.last_known_is_dark === "boolean" ? theme.last_known_is_dark : true;
    await updateAllTabIcons(currentSystemIsDark);
    await setupOffscreenDocument();
  } catch (_) {
    setupOffscreenDocument();
  }
})();

chrome.runtime.onInstalled.addListener(async (details) => {
  await setupOffscreenDocument();
  try {
    const existing = await chrome.storage.local.get([
      "mode",
      "autoConnect",
      "autoDisconnectOnLastTabClose",
      "connectionMode",
      "selectedRegions",
      "xpgLocalSyncEnabled"
    ]);
    const defaultsToSet = {};
    // Force safe Include-Only default on install or v1->v2 upgrade
    if (details.reason === "install" || !existing.mode) {
      defaultsToSet.mode = "include";
    }
    if (typeof existing.autoConnect !== "boolean") {
      defaultsToSet.autoConnect = false;
    }
    if (typeof existing.autoDisconnectOnLastTabClose !== "boolean") {
      defaultsToSet.autoDisconnectOnLastTabClose = true;
    }
    if (!existing.connectionMode) {
      defaultsToSet.connectionMode = "proxy";
    }
    if (!Array.isArray(existing.selectedRegions) || existing.selectedRegions.length === 0) {
      defaultsToSet.selectedRegions = [...DEFAULT_REGION_CODES];
    }
    if (typeof existing.xpgLocalSyncEnabled !== "boolean") {
      defaultsToSet.xpgLocalSyncEnabled = true;
    }
    if (Object.keys(defaultsToSet).length > 0) {
      await chrome.storage.local.set(defaultsToSet);
    }
  } catch (_) {}

  const stored = await refreshCachedSettings();
  await syncOpenTabsState(stored);
  await updateAllTabIcons();
});

chrome.runtime.onStartup.addListener(async () => {
  await setupOffscreenDocument();
  const stored = await refreshCachedSettings();

  // Safety: never auto-connect on browser startup unless user explicitly enabled autoConnect
  if (stored.active && !stored.autoConnect) {
    await disconnect("startup_safety");
    return;
  }

  await syncOpenTabsState(stored);
  await updateAllTabIcons();
  if (stored.active) {
    try {
      await applyProxySettings(stored, {});
      if (stored.webrtcProtection) await enableWebRtcLeakProtection();
    } catch (_) {}
  }
});
