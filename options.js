const $ = (id) => document.getElementById(id);

const send = async (type, extra = {}) => {
  try {
    return await chrome.runtime.sendMessage(Object.assign({ type }, extra));
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
};

const VIEW_META = {
  scraper: {
    title: "Free Secure Proxy Scraper",
    subtitle: "Scrape and benchmark live SOCKS5 & HTTPS proxies from privacy-friendly regions. Plain HTTP proxies are strictly blocked."
  },
  rules: {
    title: "Site Rules & Tab Isolation",
    subtitle: "Default Include-Only mode ensures only listed websites and their tab subresources use the proxy."
  },
  xprivacyguard: {
    title: "xPrivacyGuard & Cloudflare Exclude Sync",
    subtitle: "Automatically excludes ONLY your current SiteTunnel proxy IP and removes old IPs on switch or disconnect."
  },
  cloudflare: {
    title: "Cloudflare WARP Local Proxy",
    subtitle: "Optional secondary profile for routing listed tabs through your local Cloudflare WARP SOCKS5 listener."
  }
};

let currentState = null;
let selectedRegions = new Set();

let toastTimer = null;
function showToast(msg, type = "success") {
  const el = $("statusToast");
  if (!el) return;
  el.textContent = msg;
  el.className = "statusToast " + type;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = "statusToast";
    el.textContent = "";
  }, 4200);
}

function switchView(viewId) {
  const id = VIEW_META[viewId] ? viewId : "scraper";
  document.querySelectorAll(".navItem").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === id);
  });
  document.querySelectorAll(".viewPanel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === "view-" + id);
  });
  $("viewTitle").textContent = VIEW_META[id].title;
  $("viewSubtitle").textContent = VIEW_META[id].subtitle;
}

document.querySelectorAll(".navItem").forEach((btn) => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.view;
    window.location.hash = view;
    switchView(view);
  });
});

function renderRegionChips(regions) {
  const container = $("regionChips");
  container.innerHTML = "";
  for (const r of regions) {
    const label = document.createElement("label");
    label.className = "regionChip" + (selectedRegions.has(r.code) ? " selected" : "");

    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = selectedRegions.has(r.code);
    input.addEventListener("change", () => {
      if (input.checked) selectedRegions.add(r.code);
      else selectedRegions.delete(r.code);
      label.classList.toggle("selected", input.checked);
    });

    const text = document.createElement("span");
    text.textContent = `${r.code} · ${r.name}`;

    label.appendChild(input);
    label.appendChild(text);
    container.appendChild(label);
  }
}

function renderProxyTable(proxies, state) {
  const tbody = $("proxyTableBody");
  $("proxyCountBadge").textContent = `${proxies.length} proxies`;
  tbody.innerHTML = "";

  if (!proxies.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="emptyRow">No proxies scraped yet. Click "Scrape Fresh Proxies" above.</td></tr>';
    return;
  }

  const currentId = state?.proxyHost ? `${state.proxyProtocol}://${state.proxyHost}:${state.proxyPort}` : "";

  for (const p of proxies) {
    const tr = document.createElement("tr");
    if (p.id === currentId && state?.connectionMode === "proxy") {
      tr.className = "activeRow";
    }

    const tdRegion = document.createElement("td");
    tdRegion.textContent = p.city ? `${p.country} (${p.city})` : `${p.country} · ${p.countryName || p.country}`;

    const tdProto = document.createElement("td");
    const protoBadge = document.createElement("span");
    protoBadge.className = "badge";
    protoBadge.textContent = p.protocol.toUpperCase();
    tdProto.appendChild(protoBadge);

    const tdAddr = document.createElement("td");
    tdAddr.className = "mono";
    tdAddr.textContent = `${p.host}:${p.port}`;

    const tdAnon = document.createElement("td");
    tdAnon.textContent = p.anonymity || "standard";

    const tdLat = document.createElement("td");
    if (p.verified && p.latencyMs != null) {
      tdLat.innerHTML = `<span style="color:var(--success);font-weight:700;">✓ ${p.latencyMs}ms</span>` +
        (p.exitLoc ? ` <span class="muted">(${p.exitLoc})</span>` : "");
    } else if (p.failed) {
      tdLat.innerHTML = `<span style="color:var(--danger);">✕ Timed out</span>`;
    } else {
      tdLat.innerHTML = `<span class="muted">Score ${p.score || 1}</span>`;
    }

    const tdAct = document.createElement("td");
    tdAct.style.textAlign = "right";
    tdAct.style.whiteSpace = "nowrap";

    const testBtn = document.createElement("button");
    testBtn.className = "smallBtn";
    testBtn.textContent = "Test";
    testBtn.style.marginRight = "6px";
    testBtn.addEventListener("click", async () => {
      testBtn.disabled = true;
      testBtn.textContent = "…";
      const res = await send("TEST_ACTIVE_PROXY", {
        endpoint: { protocol: p.protocol, host: p.host, port: p.port }
      });
      if (res?.ok) {
        p.verified = true;
        p.failed = false;
        p.latencyMs = res.latencyMs;
        p.exitLoc = res.loc;
        showToast(`Verified ${p.host}:${p.port} in ${res.latencyMs}ms!`, "success");
      } else {
        p.verified = false;
        p.failed = true;
        showToast(res?.error || "Proxy timed out.", "error");
      }
      testBtn.disabled = false;
      testBtn.textContent = "Test";
      renderProxyTable(proxies, currentState);
    });

    const useBtn = document.createElement("button");
    useBtn.className = p.id === currentId ? "secondary" : "primary";
    useBtn.style.padding = "4px 10px";
    useBtn.style.fontSize = "11px";
    useBtn.textContent = p.id === currentId ? "Active" : "Use";
    useBtn.addEventListener("click", async () => {
      const res = await send("SELECT_PROXY", {
        protocol: p.protocol,
        host: p.host,
        port: p.port,
        country: p.country,
        countryName: p.countryName,
        city: p.city,
        latencyMs: p.latencyMs,
        rankScore: p.rankScore
      });
      if (res?.ok) {
        showToast(`Selected ${p.protocol.toUpperCase()} ${p.host}:${p.port}`, "success");
        await loadState();
      } else {
        showToast(res?.error || "Could not select proxy.", "error");
      }
    });

    tdAct.appendChild(testBtn);
    tdAct.appendChild(useBtn);

    tr.appendChild(tdRegion);
    tr.appendChild(tdProto);
    tr.appendChild(tdAddr);
    tr.appendChild(tdAnon);
    tr.appendChild(tdLat);
    tr.appendChild(tdAct);
    tbody.appendChild(tr);
  }
}

// Region Preset Buttons
$("selectDefaultRegionsBtn").addEventListener("click", () => {
  if (!currentState?.regionsCatalog) return;
  selectedRegions = new Set(currentState.regionsCatalog.filter((r) => r.defaultSelected).map((r) => r.code));
  renderRegionChips(currentState.regionsCatalog);
});

$("selectAllRegionsBtn").addEventListener("click", () => {
  if (!currentState?.regionsCatalog) return;
  selectedRegions = new Set(currentState.regionsCatalog.map((r) => r.code));
  renderRegionChips(currentState.regionsCatalog);
});

// Scrape Fresh Proxies
$("scrapeProxiesBtn").addEventListener("click", async () => {
  const btn = $("scrapeProxiesBtn");
  btn.disabled = true;
  btn.textContent = "Scraping…";
  try {
    const regions = Array.from(selectedRegions);
    const protocolFilter = $("protocolFilterSelect").value;
    const res = await send("SCRAPE_PROXIES", { regions, protocolFilter });
    if (!res?.ok) throw new Error(res?.error || "Scrape failed.");
    showToast(`Scraped ${res.proxies.length} secure SOCKS5/HTTPS proxies!`, "success");
    await loadState();
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Scrape Fresh Proxies";
  }
});

// Benchmark Top 10 & Pick Fastest
$("benchmarkProxiesBtn").addEventListener("click", async () => {
  const btn = $("benchmarkProxiesBtn");
  btn.disabled = true;
  btn.textContent = "Benchmarking…";
  try {
    const res = await send("BENCHMARK_PROXIES", { limit: 10, autoSelectFastest: true });
    if (!res?.ok) throw new Error(res?.error || "Benchmark failed.");
    if (res.fastest) {
      showToast(
        `Fastest: ${res.fastest.protocol.toUpperCase()} ${res.fastest.host}:${res.fastest.port} (${res.fastest.latencyMs}ms)`,
        "success"
      );
    } else {
      showToast("None of the top 10 responded in time. Try scraping again.", "error");
    }
    await loadState();
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "⚡ Benchmark Top 10 & Pick Fastest";
  }
});

// Manual Secure Proxy
$("saveManualProxyBtn").addEventListener("click", async () => {
  const protocol = $("manualProtocolSelect").value;
  const host = $("manualHostInput").value.trim();
  const port = Number($("manualPortInput").value);

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    showToast("Enter a valid IP/host and port (1-65535).", "error");
    return;
  }

  const res = await send("SELECT_PROXY", {
    protocol,
    host,
    port,
    country: "CUSTOM",
    countryName: "Manual Proxy"
  });
  if (res?.ok) {
    showToast(`Active proxy set to ${protocol.toUpperCase()} ${host}:${port}`, "success");
    await loadState();
  } else {
    showToast(res?.error || "Invalid proxy.", "error");
  }
});

// Site Rules & Safety
function parseSites() {
  const parts = $("siteList").value.split(/[\n,;]+/);
  const out = [];
  const seen = new Set();
  for (const raw of parts) {
    const host = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split(/[/?#:]/)[0]
      .replace(/^\*?\./, "")
      .replace(/\.$/, "")
      .replace(/^www\./, "");
    if (!host || host.startsWith("#") || !host.includes(".")) continue;
    if (!seen.has(host)) {
      seen.add(host);
      out.push(host);
    }
  }
  return out;
}

async function saveSiteRules() {
  const sites = parseSites();
  $("siteList").value = sites.join("\n");
  $("siteCountBadge").textContent = `${sites.length} domains`;
  const mode = $("modeExclude").checked ? "exclude" : "include";
  const res = await send("SAVE_RULES", { sites, mode });
  if (res?.ok) {
    showToast(`Saved ${sites.length} domain rule(s) in ${mode} mode.`, "success");
    $("siteStatus").textContent = `Active: ${sites.length} domain(s) in ${mode.toUpperCase()} mode.`;
  } else {
    showToast("Could not save site rules.", "error");
  }
}

$("saveSitesBtn").addEventListener("click", saveSiteRules);
$("modeInclude").addEventListener("change", saveSiteRules);
$("modeExclude").addEventListener("change", saveSiteRules);

$("clearSitesBtn").addEventListener("click", async () => {
  $("siteList").value = "";
  $("siteCountBadge").textContent = "0 domains";
  const mode = $("modeExclude").checked ? "exclude" : "include";
  await send("SAVE_RULES", { sites: [], mode });
  showToast("Domain list cleared.", "success");
});

$("saveSafetyBtn").addEventListener("click", async () => {
  const res = await send("SAVE_SAFETY_SETTINGS", {
    tabRouting: $("tabRoutingToggle").checked,
    autoDisconnectOnLastTabClose: $("autoDisconnectToggle").checked,
    autoConnect: $("autoConnectToggle").checked,
    webrtcProtection: $("webrtcProtectionToggle").checked,
    checkRankOnConnect: $("checkRankOnConnectToggle").checked,
    autoSwitchOnLowRank: $("autoSwitchOnLowRankToggle").checked,
    fallbackPolicy: $("fallbackPolicySelect").value
  });
  if (res?.ok) {
    showToast("Safety & tab isolation settings saved.", "success");
    await loadState();
  } else {
    showToast(res?.error || "Failed to save settings.", "error");
  }
});

$("clearSubresourceCacheBtn").addEventListener("click", async () => {
  await send("CLEAR_SUBRESOURCE_CACHE");
  showToast("Cleared learned tab subresource cache.", "success");
});

// xPrivacyGuard Sync Settings
$("saveSyncConfigBtn").addEventListener("click", async () => {
  const res = await send("SAVE_XPG_SYNC", {
    xpgLocalSyncEnabled: $("xpgWindowsEnabled").checked,
    xpgLocalSyncUrl: $("xpgWindowsUrl").value.trim(),
    xpgChromeEnabled: $("xpgChromeEnabled").checked,
    xpgChromeExtId: $("xpgChromeExtId").value.trim(),
    cfSyncEnabled: $("cfSplitTunnelEnabled").checked,
    cfAccountId: $("cfAccountId").value.trim(),
    cfApiToken: $("cfApiToken").value.trim()
  });
  if (res?.ok) {
    showToast("Exclude sync settings saved.", "success");
    await loadState();
  } else {
    showToast(res?.error || "Failed to save sync settings.", "error");
  }
});

$("copyActiveBypassBtn").addEventListener("click", async () => {
  const ip = currentState?.lastSyncedBypassIp || (currentState?.connectionMode === "proxy" ? currentState?.proxyHost : "");
  if (!ip) return;
  await navigator.clipboard.writeText(`${ip}/32`);
  showToast(`Copied ${ip}/32 to clipboard!`, "success");
});

$("forceSyncNowBtn").addEventListener("click", async () => {
  const res = await send("SYNC_XPG_NOW");
  if (res?.ok) {
    showToast("Exclude sync completed.", "success");
    await loadState();
  } else {
    showToast(res?.error || "Sync failed.", "error");
  }
});

$("forceClearBypassBtn").addEventListener("click", async () => {
  const res = await send("CLEAR_XPG_NOW");
  if (res?.ok) {
    showToast("Cleared excluded proxy IP across all targets.", "success");
    await loadState();
  } else {
    showToast(res?.error || "Clear failed.", "error");
  }
});

// Cloudflare Local Proxy
$("saveWarpConfigBtn").addEventListener("click", async () => {
  const res = await send("SAVE_WARP_CONFIG", {
    warpHost: $("warpHostInput").value.trim() || "127.0.0.1",
    warpPort: Number($("warpPortInput").value),
    warpProtocol: $("warpProtocolSelect").value
  });
  if (res?.ok) {
    showToast("Cloudflare Local Proxy settings saved.", "success");
    await loadState();
  } else {
    showToast(res?.error || "Failed to save WARP config.", "error");
  }
});

$("switchToWarpBtn").addEventListener("click", async () => {
  await send("SET_CONNECTION_MODE", { connectionMode: "warp" });
  showToast("Switched active profile to Cloudflare Local Proxy.", "success");
  await loadState();
});

$("testWarpBtn").addEventListener("click", async () => {
  const box = $("warpDiagBox");
  box.style.display = "block";
  box.className = "diagBox";
  box.textContent = "Testing local Cloudflare WARP SOCKS5 proxy…";
  const res = await send("TEST_ACTIVE_PROXY", {
    endpoint: {
      protocol: $("warpProtocolSelect").value,
      host: $("warpHostInput").value.trim() || "127.0.0.1",
      port: Number($("warpPortInput").value) || 40000
    }
  });
  if (res?.ok && res.warpActive) {
    box.className = "diagBox success";
    box.innerHTML = `<strong>✓ WARP Active (${res.latencyMs}ms)</strong> · Exit IP: <code>${res.ip}</code> · Colo: <code>${res.colo}</code> (${res.loc})`;
  } else if (res?.ok) {
    box.className = "diagBox error";
    box.textContent = "Reached Cloudflare, but WARP reported warp=off. Turn WARP ON in Windows.";
  } else {
    box.className = "diagBox error";
    box.textContent = "✕ " + (res?.error || "Local WARP proxy unreachable.");
  }
});

async function loadState() {
  const state = await send("GET_STATE");
  if (!state || state.ok === false) return;
  currentState = state;

  // Drawer status
  $("drawerStatusDot").className = "statusDot" + (state.active ? " on" : "");
  $("drawerStatusText").textContent = state.active ? "Connected" : "Disconnected";
  $("drawerActiveEndpoint").textContent =
    state.connectionMode === "warp"
      ? `WARP ${state.warpHost}:${state.warpPort}`
      : state.proxyHost
      ? `${state.proxyProtocol.toUpperCase()} ${state.proxyHost}:${state.proxyPort}`
      : "None selected";
  $("drawerBypassSummary").textContent = state.lastSyncedBypassIp
    ? `Exclude IP: ${state.lastSyncedBypassIp}/32`
    : "Exclude IP: Cleared";

  // Scraper view
  if (selectedRegions.size === 0) {
    selectedRegions = new Set(Array.isArray(state.selectedRegions) ? state.selectedRegions : []);
  }
  renderRegionChips(state.regionsCatalog || []);
  $("protocolFilterSelect").value = state.scraperProtocolFilter || "all";
  if (state.lastScrapedAt) {
    $("scraperSummary").textContent = `Last scraped: ${new Date(state.lastScrapedAt).toLocaleTimeString()} · ${(state.scrapedProxies || []).length} secure proxies ready.`;
  }
  renderProxyTable(state.scrapedProxies || [], state);

  // Rules & Safety view
  $("modeInclude").checked = state.mode !== "exclude";
  $("modeExclude").checked = state.mode === "exclude";
  $("tabRoutingToggle").checked = state.tabRouting !== false;
  $("autoDisconnectToggle").checked = state.autoDisconnectOnLastTabClose !== false;
  $("autoConnectToggle").checked = Boolean(state.autoConnect);
  $("webrtcProtectionToggle").checked = Boolean(state.webrtcProtection);
  $("checkRankOnConnectToggle").checked = state.checkRankOnConnect !== false;
  $("autoSwitchOnLowRankToggle").checked = Boolean(state.autoSwitchOnLowRank);
  $("fallbackPolicySelect").value = state.fallbackPolicy || "fail-closed";
  if (document.activeElement !== $("siteList")) {
    $("siteList").value = (state.sites || []).join("\n");
  }
  $("siteCountBadge").textContent = `${(state.sites || []).length} domains`;

  // xPrivacyGuard Sync view
  const activeIp = state.lastSyncedBypassIp || "";
  $("activeBypassIpDisplay").textContent = activeIp ? `${activeIp}/32` : "None (Cleared)";
  $("syncStateBadge").textContent = activeIp ? "ACTIVE" : "CLEARED";
  $("syncStateBadge").className = "badge" + (activeIp ? " ok" : "");
  $("copyActiveBypassBtn").disabled = !activeIp;

  $("xpgWindowsEnabled").checked = state.xpgLocalSyncEnabled !== false;
  $("xpgWindowsUrl").value = state.xpgLocalSyncUrl || "http://127.0.0.1:47910/api/sitetunnel-bypass";
  $("xpgChromeEnabled").checked = Boolean(state.xpgChromeEnabled);
  $("xpgChromeExtId").value = state.xpgChromeExtId || "";
  $("cfSplitTunnelEnabled").checked = Boolean(state.cfSyncEnabled);
  $("cfAccountId").value = state.cfAccountId || "";
  $("cfApiToken").value = state.cfApiToken || "";

  if (state.lastBypassSyncStatus) {
    const s = state.lastBypassSyncStatus;
    const box = $("syncDetailsBox");
    box.style.display = "block";
    const lines = [];
    if (s.windows?.enabled) lines.push(`Windows xPrivacyGuard: ${s.windows.ok ? "✓" : "✕"} ${s.windows.status}`);
    if (s.cloudflare?.enabled) lines.push(`Cloudflare Zero Trust: ${s.cloudflare.ok ? "✓" : "✕"} ${s.cloudflare.status}`);
    if (s.chrome?.enabled) lines.push(`xPrivacyGuard Chrome: ${s.chrome.ok ? "✓" : "✕"} ${s.chrome.status}`);
    box.textContent = lines.length ? lines.join("  |  ") : "No automatic sync targets enabled.";
  }

  // Cloudflare Local view
  $("warpHostInput").value = state.warpHost || "127.0.0.1";
  $("warpPortInput").value = state.warpPort || 40000;
  $("warpProtocolSelect").value = state.warpProtocol || "socks5";
}

(async function init() {
  const hash = window.location.hash.replace(/^#/, "");
  const alias = hash === "sync" ? "xprivacyguard" : hash;
  if (alias && VIEW_META[alias]) switchView(alias);
  await loadState();
})();
