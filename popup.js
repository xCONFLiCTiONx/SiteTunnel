try {
  const isDarkMode = window.matchMedia("(prefers-color-scheme: dark)").matches;
  chrome.runtime.sendMessage({ action: "updateIcon", type: "UPDATE_THEME_ICON", isDarkMode });
} catch (_) {}

const $ = (id) => document.getElementById(id);

let currentTabHost = "";
let savedSites = [];
let currentState = null;

const send = async (type, extra = {}) => {
  try {
    return await chrome.runtime.sendMessage(Object.assign({ type }, extra));
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
};

const ICON_PATH_DEFAULT =
  "M5.5 13h4c.83 0 1.5-.67 1.5-1.5v-9A1.5 1.5 0 0 0 9.5 1h-4A1.5 1.5 0 0 0 4 2.5v9c0 .83.67 1.5 1.5 1.5m.65-8.85A.5.5 0 0 1 6.5 4h2a.5.5 0 1 1 0 1h-2a.5.5 0 0 1-.5-.5.5.5 0 0 1 .15-.35m0 4A.5.5 0 0 1 6.5 8h2a.5.5 0 1 1 0 1h-2a.5.5 0 0 1-.5-.5.5.5 0 0 1 .15-.35m0 2A.5.5 0 0 1 6.5 10h2a.5.5 0 1 1 0 1h-2a.5.5 0 0 1-.35-.85m7.82 4.17-1.5-4A.5.5 0 0 0 12 10v1.5A2.5 2.5 0 0 1 9.5 14h-4A2.5 2.5 0 0 1 3 11.5V10a.5.5 0 0 0-.47.32l-1.5 4q-.05.12-.03.24a.5.5 0 0 0 .5.44h12a.5.5 0 0 0 .41-.22.5.5 0 0 0 .06-.46";
const ICON_PATH_CONNECTED =
  "M10 8h.5a.5.5 0 1 0 0-1H10V5.5A2.5 2.5 0 0 0 9.5 4h1a.5.5 0 1 0 0-1h-1a.5.5 0 0 0-.5.5v.01A2.5 2.5 0 0 0 7.5 3H7v-.5A1.5 1.5 0 0 1 8.5 1h3A1.5 1.5 0 0 1 13 2.5v6c0 .83-.67 1.5-1.5 1.5H10zm4 .41.97 2.93a.5.5 0 0 1-.07.45.5.5 0 0 1-.4.21h-3.25l-.33-.97V11h.58A2.5 2.5 0 0 0 14 8.5zm-4 3 .98 2.93a.5.5 0 0 1-.07.45.5.5 0 0 1-.4.21h-9a.5.5 0 0 1-.5-.42 1 1 0 0 1 .02-.24L2 11.42v.08A2.5 2.5 0 0 0 4.5 14h3a2.5 2.5 0 0 0 2.5-2.5zM7.5 13h-3A1.5 1.5 0 0 1 3 11.5v-6A1.5 1.5 0 0 1 4.5 4h3A1.5 1.5 0 0 1 9 5.5v6c0 .83-.67 1.5-1.5 1.5m-2-7a.5.5 0 1 0 0 1h1a.5.5 0 1 0 0-1zm0 4a.5.5 0 1 0 0 1h1a.5.5 0 1 0 0-1z";

function updateBrandIcon(isConnected) {
  const brandEl = $("brandIcon");
  if (!brandEl) return;
  const path = isConnected ? ICON_PATH_CONNECTED : ICON_PATH_DEFAULT;
  const color = isConnected ? "#F38020" : "#F4F4F5";
  brandEl.innerHTML =
    `<svg width="20" height="20" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill="${color}" d="${path}"/></svg>`;
}

function openSettings(hash = "") {
  const url = chrome.runtime.getURL("options.html") + (hash ? "#" + hash : "");
  chrome.tabs.create({ url });
}

$("openSettingsBtn").addEventListener("click", () => openSettings());
$("footerSettingsBtn").addEventListener("click", () => openSettings());
$("quickEditBtn").addEventListener("click", () =>
  openSettings(currentState?.connectionMode === "warp" ? "cloudflare" : "scraper")
);
$("openSyncSettingsBtn").addEventListener("click", () => openSettings("xprivacyguard"));
$("manageRulesLink").addEventListener("click", () => openSettings("rules"));

let messageTimer = null;
function setMessage(text, type = "normal") {
  const el = $("message");
  if (!el) return;
  el.textContent = text;
  el.className = "message " + (type === "error" ? "error" : type === "success" ? "success" : "");
  if (messageTimer) clearTimeout(messageTimer);
  if (type === "success" || type === "error") {
    messageTimer = setTimeout(() => {
      el.textContent = "";
      el.className = "message";
    }, 4000);
  }
}

function normalizeHost(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split(/[/?#:]/)[0]
    .replace(/^\*?\./, "")
    .replace(/\.$/, "")
    .replace(/^www\./, "");
}

function hostMatches(host, domain) {
  return host === domain || host.endsWith("." + domain);
}

// Profile Switcher
$("tabModeProxy").addEventListener("click", async () => {
  await send("SET_CONNECTION_MODE", { connectionMode: "proxy" });
  await updateState();
});

$("tabModeWarp").addEventListener("click", async () => {
  await send("SET_CONNECTION_MODE", { connectionMode: "warp" });
  await updateState();
});

// Quick Proxy Dropdown
$("quickProxySelect").addEventListener("change", async () => {
  const val = $("quickProxySelect").value;
  if (!val || !currentState?.scrapedProxies) return;
  const chosen = currentState.scrapedProxies.find((p) => p.id === val);
  if (!chosen) return;

  const res = await send("SELECT_PROXY", {
    protocol: chosen.protocol,
    host: chosen.host,
    port: chosen.port,
    country: chosen.country,
    countryName: chosen.countryName,
    city: chosen.city,
    latencyMs: chosen.latencyMs,
    rankScore: chosen.rankScore
  });
  if (res?.ok) {
    setMessage(`Selected ${chosen.protocol.toUpperCase()} ${chosen.host}:${chosen.port} (${chosen.country})`, "success");
    await updateState();
  } else {
    setMessage(res?.error || "Failed to select proxy.", "error");
  }
});

// Switch to Top Ranked button (shown when on-connect rank check warns of degraded/missing proxy)
if ($("switchTopRankedBtn")) {
  $("switchTopRankedBtn").addEventListener("click", async () => {
    const top = currentState?.scrapedProxies?.[0];
    if (!top) {
      $("findFastestBtn").click();
      return;
    }
    $("switchTopRankedBtn").disabled = true;
    try {
      const res = await send("SELECT_PROXY", {
        protocol: top.protocol,
        host: top.host,
        port: top.port,
        country: top.country,
        countryName: top.countryName,
        city: top.city,
        latencyMs: top.latencyMs,
        rankScore: top.rankScore
      });
      if (res?.ok) {
        setMessage(`Switched to top-ranked ${top.country} ${top.protocol.toUpperCase()} (${top.host}:${top.port})`, "success");
        await updateState();
      } else {
        setMessage(res?.error || "Could not switch proxy.", "error");
      }
    } finally {
      $("switchTopRankedBtn").disabled = false;
    }
  });
}

// Scrape & Find Fastest Button
$("findFastestBtn").addEventListener("click", async () => {
  const btn = $("findFastestBtn");
  btn.disabled = true;
  btn.textContent = "Testing…";
  setMessage("Scraping & benchmarking top secure proxies…", "normal");

  try {
    const scrapeRes = await send("SCRAPE_PROXIES");
    if (!scrapeRes?.ok || !scrapeRes.proxies?.length) {
      throw new Error("No secure SOCKS5/HTTPS proxies returned from feeds.");
    }
    setMessage(`Scraped ${scrapeRes.proxies.length} proxies. Benchmarking fastest…`, "normal");
    const benchRes = await send("BENCHMARK_PROXIES", { limit: 8, autoSelectFastest: true });
    if (!benchRes?.ok) throw new Error(benchRes?.error || "Benchmark failed.");

    if (benchRes.fastest) {
      setMessage(
        `Fastest: ${benchRes.fastest.protocol.toUpperCase()} ${benchRes.fastest.country} (${benchRes.fastest.latencyMs}ms)`,
        "success"
      );
    } else {
      setMessage("Scraped list updated, but top 8 timed out. Try testing more in Settings.", "error");
    }
    await updateState();
  } catch (err) {
    setMessage(err.message || "Scrape failed.", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "⚡ Fastest";
  }
});

// Connect / Disconnect / Test
$("connectBtn").addEventListener("click", async () => {
  $("connectBtn").disabled = true;
  setMessage("Connecting…", "normal");
  try {
    const res = await send("CONNECT");
    if (!res?.ok) throw new Error(res?.error || "Connection failed.");
    setMessage("Connected! Only listed tabs are routed.", "success");
    await updateState();
  } catch (err) {
    setMessage(err.message || "Could not connect.", "error");
  } finally {
    $("connectBtn").disabled = false;
  }
});

$("disconnectBtn").addEventListener("click", async () => {
  $("disconnectBtn").disabled = true;
  try {
    const res = await send("DISCONNECT");
    if (!res?.ok) throw new Error(res?.error || "Disconnect failed.");
    setMessage("Disconnected & xPrivacyGuard exclude IP cleared.", "normal");
    await updateState();
  } catch (err) {
    setMessage(err.message || "Could not disconnect.", "error");
  } finally {
    $("disconnectBtn").disabled = false;
  }
});

$("testProxyBtn").addEventListener("click", async () => {
  const btn = $("testProxyBtn");
  btn.disabled = true;
  const row = $("diagResultRow");
  const el = $("diagResult");
  row.style.display = "block";
  row.className = "diagResultRow";
  el.textContent = "Testing live proxy connectivity…";

  try {
    const res = await send("TEST_ACTIVE_PROXY");
    if (!res?.ok) {
      row.className = "diagResultRow error";
      el.textContent = "✕ " + (res?.error || "Proxy unreachable.");
      setMessage("Proxy test failed.", "error");
      return;
    }
    row.className = "diagResultRow success";
    if (res.mode === "warp") {
      el.innerHTML = `<strong>✓ WARP ${res.warpActive ? "Active" : "OFF"}</strong> · Exit: <code>${res.ip}</code> (${res.loc}) · ${res.latencyMs}ms`;
    } else {
      el.innerHTML = `<strong>✓ Reachable (${res.latencyMs}ms)</strong> · Exit IP: <code>${res.ip}</code> (${res.loc})`;
    }
    setMessage("Proxy verified!", "success");
  } catch (err) {
    row.className = "diagResultRow error";
    el.textContent = "✕ " + err.message;
  } finally {
    btn.disabled = false;
    await updateState();
  }
});

// Copy Active Bypass IP
$("copyBypassIpBtn").addEventListener("click", async () => {
  const ip = currentState?.lastSyncedBypassIp || (currentState?.connectionMode === "proxy" ? currentState?.proxyHost : "");
  if (!ip) return;
  try {
    await navigator.clipboard.writeText(`${ip}/32`);
    setMessage(`Copied ${ip}/32 to clipboard!`, "success");
  } catch (_) {
    setMessage("Clipboard copy failed.", "error");
  }
});

// Current Site Include Toggle
$("currentSiteBtn").addEventListener("click", async () => {
  if (!currentTabHost || !currentState) return;
  const isPresent = savedSites.includes(currentTabHost);
  savedSites = isPresent ? savedSites.filter((s) => s !== currentTabHost) : [...savedSites, currentTabHost];
  await send("SAVE_RULES", { sites: savedSites, mode: currentState.mode });
  setMessage((isPresent ? "Removed " : "Added ") + currentTabHost + " to rules.", "success");
  await updateState();
});

// Quick Safety Toggles
$("tabRoutingQuickToggle").addEventListener("change", async () => {
  const tabRouting = $("tabRoutingQuickToggle").checked;
  await send("SAVE_SAFETY_SETTINGS", { tabRouting });
  setMessage(tabRouting ? "Whole-Tab Isolation enabled." : "Domain-only routing enabled.", "success");
  await updateState();
});

$("autoDisconnectQuickToggle").addEventListener("change", async () => {
  const autoDisconnectOnLastTabClose = $("autoDisconnectQuickToggle").checked;
  await send("SAVE_SAFETY_SETTINGS", { autoDisconnectOnLastTabClose });
  setMessage(
    autoDisconnectOnLastTabClose ? "Auto-Disconnect on last tab close ON." : "Auto-Disconnect OFF.",
    "success"
  );
  await updateState();
});

$("autoConnectQuickToggle").addEventListener("change", async () => {
  const autoConnect = $("autoConnectQuickToggle").checked;
  await send("SAVE_SAFETY_SETTINGS", { autoConnect });
  setMessage(autoConnect ? "Auto-Connect on listed sites ON." : "Auto-Connect OFF (manual only).", "success");
  await updateState();
});

function populateQuickProxyDropdown(state) {
  const sel = $("quickProxySelect");
  const list = Array.isArray(state.scrapedProxies) ? state.scrapedProxies.slice(0, 30) : [];
  sel.innerHTML = "";

  if (list.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Click '⚡ Fastest' to scrape SG / SE / CH / NL…";
    sel.appendChild(opt);
    return;
  }

  const currentId = state.proxyHost ? `${state.proxyProtocol}://${state.proxyHost}:${state.proxyPort}` : "";
  let matchedCurrent = false;

  for (const p of list) {
    const opt = document.createElement("option");
    opt.value = p.id;
    const ms = p.latencyMs ? ` · ${p.latencyMs}ms` : "";
    const tag = p.verified ? "✓ " : "";
    opt.textContent = `${tag}[${p.country}] ${p.protocol.toUpperCase()} ${p.host}:${p.port}${ms}`;
    if (p.id === currentId) {
      opt.selected = true;
      matchedCurrent = true;
    }
    sel.appendChild(opt);
  }

  if (currentId && !matchedCurrent) {
    const customOpt = document.createElement("option");
    customOpt.value = currentId;
    customOpt.selected = true;
    customOpt.textContent = `[Custom] ${state.proxyProtocol.toUpperCase()} ${state.proxyHost}:${state.proxyPort}`;
    sel.prepend(customOpt);
  }
}

function updateCurrentSiteUI() {
  $("rulesCountSpan").textContent = savedSites.length;
  if (!currentTabHost) {
    $("currentSiteDomain").textContent = "Browser page";
    $("currentSiteBtn").disabled = true;
    $("currentSiteBtn").textContent = "+ Include Site";
    return;
  }
  $("currentSiteDomain").textContent = currentTabHost;
  $("currentSiteBtn").disabled = false;

  const isPresent = savedSites.includes(currentTabHost);
  const isInclude = (currentState?.mode || "include") === "include";
  if (isPresent) {
    $("currentSiteBtn").textContent = isInclude ? "Remove Site" : "Remove Bypass";
    $("currentSiteBtn").className = "secondary siteToggleBtn";
  } else {
    $("currentSiteBtn").textContent = isInclude ? "+ Include Site" : "Bypass Site";
    $("currentSiteBtn").className = "primary siteToggleBtn";
  }
}

async function detectCurrentTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const parsed = tab?.url ? new URL(tab.url) : null;
    if (parsed && ["http:", "https:"].includes(parsed.protocol) && parsed.hostname?.includes(".")) {
      currentTabHost = normalizeHost(parsed.hostname);
    } else {
      currentTabHost = "";
    }
  } catch (_) {
    currentTabHost = "";
  }
  updateCurrentSiteUI();
}

async function updateState() {
  const state = await send("GET_STATE");
  if (!state || state.ok === false) return;
  currentState = state;
  savedSites = Array.isArray(state.sites) ? state.sites : [];

  const isWarp = state.connectionMode === "warp";
  const active = Boolean(state.active);

  // Profile Tabs
  $("tabModeProxy").classList.toggle("active", !isWarp);
  $("tabModeWarp").classList.toggle("active", isWarp);
  $("proxyToolsSection").style.display = isWarp ? "none" : "block";
  $("endpointCardTitle").textContent = isWarp ? "CLOUDFLARE WARP LOCAL PROXY" : "SECURE FREE / CUSTOM PROXY";
  $("quickEditBtn").textContent = isWarp ? "Edit ↗" : "Scraper ↗";

  if (isWarp) {
    $("endpointText").textContent = `${state.warpHost}:${state.warpPort}`;
    $("endpointMeta").textContent = "Local Cloudflare WARP listener";
    $("proxyProtocolBadge").textContent = (state.warpProtocol || "socks5").toUpperCase();
  } else {
    $("endpointText").textContent = state.proxyHost ? `${state.proxyHost}:${state.proxyPort}` : "No proxy selected";
    const metaParts = [];
    if (state.proxyCountryName || state.proxyCountry) {
      metaParts.push(state.proxyCountryName || state.proxyCountry);
    }
    if (state.proxyLatencyMs) metaParts.push(`${state.proxyLatencyMs}ms`);
    $("endpointMeta").textContent = metaParts.length ? metaParts.join(" · ") : "SOCKS5 & HTTPS only (plain HTTP blocked)";
    $("proxyProtocolBadge").textContent = (state.proxyProtocol || "socks5").toUpperCase();
    populateQuickProxyDropdown(state);
  }

  // On-Connect Rank Check Banner
  const rankRow = $("rankCheckRow");
  const rankText = $("rankCheckText");
  const switchBtn = $("switchTopRankedBtn");
  const rc = state.lastRankCheck;
  if (rankRow && !isWarp && active && rc && rc.message && rc.status !== "skipped") {
    rankRow.style.display = "flex";
    rankText.textContent = rc.message;
    if (rc.status === "missing" || rc.status === "degraded") {
      rankRow.className = "rankCheckRow warn";
      switchBtn.style.display = "inline-block";
    } else {
      rankRow.className = "rankCheckRow ok";
      switchBtn.style.display = "none";
    }
  } else if (rankRow) {
    rankRow.style.display = "none";
  }

  $("fallbackPolicyText").textContent =
    (state.fallbackPolicy === "fail-closed" ? "Fail-Closed Killswitch" : "Direct Fallback") +
    (state.webrtcProtection ? " · WebRTC Protected" : "");

  // Banner & Status Pill
  const banner = $("connectionBanner");
  const pill = $("statusPill");
  const icon = $("connectionIcon");
  const chip = $("routedTabsChip");

  if (active) {
    if (state.currentBadgeStatus === "leak" || state.currentBadgeStatus === "down") {
      banner.className = "connectionBanner error";
      icon.textContent = "!";
      $("connectionTitle").textContent = state.currentBadgeStatus === "leak" ? "Leak / Control Lost" : "Proxy Unreachable";
      $("connectionDetail").textContent = "Routed tabs blocked by fail-closed killswitch";
      pill.textContent = state.currentBadgeStatus.toUpperCase();
      pill.className = "pill err";
    } else {
      banner.className = "connectionBanner connected";
      icon.textContent = "✓";
      $("connectionTitle").textContent = isWarp ? "Connected · Cloudflare Local" : `Connected · ${state.proxyCountry || "Proxy"}`;
      $("connectionDetail").textContent = isWarp
        ? `SOCKS5 ${state.warpHost}:${state.warpPort}`
        : `${state.proxyProtocol.toUpperCase()} ${state.proxyHost}:${state.proxyPort}`;
      pill.textContent = "CONNECTED";
      pill.className = "pill on";
    }
    chip.style.display = "inline-block";
    chip.textContent = `${state.routedTabCount || 0} routed tab${state.routedTabCount === 1 ? "" : "s"}`;
    $("connectBtn").disabled = true;
    $("disconnectBtn").disabled = false;
  } else {
    banner.className = "connectionBanner disconnected";
    icon.textContent = "⚡";
    $("connectionTitle").textContent = "Disconnected";
    $("connectionDetail").textContent = state.autoConnect
      ? "Standby · Auto-Connect ON for listed sites"
      : "Manual mode · All traffic is direct";
    pill.textContent = "OFF";
    pill.className = "pill";
    chip.style.display = "none";
    $("connectBtn").disabled = !isWarp && !state.proxyHost;
    $("disconnectBtn").disabled = true;
  }

  // xPrivacyGuard Exclude IP Bar
  const syncStatus = state.lastBypassSyncStatus;
  const activeIp = active && !isWarp ? state.proxyHost : "";
  $("copyBypassIpBtn").disabled = !activeIp;

  if (activeIp) {
    const winOk = syncStatus?.windows?.ok && syncStatus?.windows?.enabled;
    const cfOk = syncStatus?.cloudflare?.ok && syncStatus?.cloudflare?.enabled;
    const badges = [];
    if (winOk) badges.push("Win ✓");
    if (cfOk) badges.push("CF ✓");
    $("xpgSyncText").textContent = badges.length
      ? `Excluding ${activeIp}/32 (${badges.join(", ")})`
      : `Active IP: ${activeIp}/32 (Click Copy for manual exclude)`;
  } else {
    $("xpgSyncText").textContent = "Cleared · No stale proxy IPs excluded";
  }

  // Routing Mode & Quick Toggles
  $("routingModeBadge").textContent =
    state.mode === "include" ? "Include Only (Tab-Scoped)" : "Exclude Mode (Global)";
  $("tabRoutingQuickToggle").checked = Boolean(state.tabRouting);
  $("autoDisconnectQuickToggle").checked = Boolean(state.autoDisconnectOnLastTabClose);
  $("autoConnectQuickToggle").checked = Boolean(state.autoConnect);

  // Current tab status
  if (currentTabHost) {
    const matched = savedSites.some((d) => hostMatches(currentTabHost, d));
    const usesProxy = state.mode === "include" ? matched : !matched;
    const isProxied = active && usesProxy;
    $("tabRouteDetail").textContent = isProxied
      ? `Current tab (${currentTabHost}): Routed (${state.discoveredCount || 0} subresources)`
      : `Current tab (${currentTabHost}): Direct`;
    updateBrandIcon(isProxied);
  } else {
    $("tabRouteDetail").textContent = active ? "Ready for listed tabs" : "Current tab: Direct";
    updateBrandIcon(active);
  }

  updateCurrentSiteUI();
}

(async function init() {
  updateBrandIcon(false);
  await detectCurrentTab();
  await updateState();
})();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local") updateState();
});
