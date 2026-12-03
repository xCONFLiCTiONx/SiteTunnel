// lib/xprivacySync.js - Atomic single-IP exclude sync for xPrivacyGuard (Windows) & Cloudflare Zero Trust
// Always replaces any previous SiteTunnel IP and clears on disconnect so stale IPs never accumulate.

import { isPublicIpv4 } from "./regions.js";

export const DEFAULT_LOCAL_SYNC_URL = "http://127.0.0.1:47910/api/sitetunnel-bypass";
const CF_MANAGED_TAG = "SiteTunnel Active Proxy (auto-managed)";

async function fetchWithTimeout(url, init = {}, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function syncLocalWindows(ip, settings) {
  if (settings.xpgLocalSyncEnabled === false) {
    return { enabled: false, ok: true, status: "Disabled" };
  }
  const url = (settings.xpgLocalSyncUrl || DEFAULT_LOCAL_SYNC_URL).trim();
  const headers = { "Content-Type": "application/json" };
  if (settings.xpgLocalSyncToken) {
    headers["X-SiteTunnel-Token"] = settings.xpgLocalSyncToken;
  }

  try {
    const resp = await fetchWithTimeout(
      url,
      ip
        ? { method: "POST", headers, body: JSON.stringify({ ip, source: "SiteTunnel" }) }
        : { method: "DELETE", headers },
      2500
    );
    if (!resp.ok) {
      return { enabled: true, ok: false, status: `HTTP ${resp.status}` };
    }
    const data = await resp.json().catch(() => ({}));
    return {
      enabled: true,
      ok: true,
      bypassIp: data.bypassIp || ip || "",
      vpnConnected: Boolean(data.vpnConnected),
      status: ip ? `Bypassing ${ip}` : "Cleared"
    };
  } catch (_) {
    return {
      enabled: true,
      ok: false,
      unreachable: true,
      status: "xPrivacyGuard Windows not running / unreachable"
    };
  }
}

async function syncCloudflareZeroTrust(ip, settings) {
  const accountId = String(settings.cfAccountId || "").trim();
  const apiToken = String(settings.cfApiToken || "").trim();
  if (!settings.cfSyncEnabled || !accountId || !apiToken) {
    return { enabled: false, ok: true, status: "Not configured" };
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/devices/policy/exclude`;
  const headers = {
    Authorization: `Bearer ${apiToken}`,
    "Content-Type": "application/json"
  };

  try {
    const getResp = await fetchWithTimeout(endpoint, { method: "GET", headers, cache: "no-store" }, 8000);
    const getData = await getResp.json().catch(() => null);
    if (!getResp.ok || !getData?.success || !Array.isArray(getData.result)) {
      const errMsg = getData?.errors?.[0]?.message || `HTTP ${getResp.status}`;
      return { enabled: true, ok: false, status: `CF GET failed: ${errMsg}` };
    }

    // Strip any previous SiteTunnel-managed entry so stale IPs are NEVER left behind
    const filtered = getData.result.filter(
      (entry) => entry && String(entry.description || "") !== CF_MANAGED_TAG
    );

    if (ip) {
      filtered.push({
        address: `${ip}/32`,
        description: CF_MANAGED_TAG
      });
    }

    const putResp = await fetchWithTimeout(
      endpoint,
      { method: "PUT", headers, body: JSON.stringify(filtered) },
      8000
    );
    const putData = await putResp.json().catch(() => null);
    if (!putResp.ok || !putData?.success) {
      const errMsg = putData?.errors?.[0]?.message || `HTTP ${putResp.status}`;
      return { enabled: true, ok: false, status: `CF PUT failed: ${errMsg}` };
    }

    return {
      enabled: true,
      ok: true,
      status: ip ? `Excluded ${ip}/32 in Zero Trust` : "Cleared from Zero Trust"
    };
  } catch (err) {
    return { enabled: true, ok: false, status: err?.message || "Cloudflare API error" };
  }
}

async function syncChromeExtension(ip, settings) {
  const extId = String(settings.xpgChromeExtId || "").trim();
  if (!settings.xpgChromeEnabled || !extId) {
    return { enabled: false, ok: true, status: "Not configured" };
  }
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(
        extId,
        { type: "SITETUNNEL_SET_MANAGED_BYPASS_IP", ip: ip || null },
        (response) => {
          const err = chrome.runtime.lastError;
          if (err) {
            resolve({ enabled: true, ok: false, status: err.message || "Extension unreachable" });
          } else if (response && response.ok) {
            resolve({ enabled: true, ok: true, status: ip ? `Excluded ${ip}` : "Cleared" });
          } else {
            resolve({ enabled: true, ok: false, status: response?.error || "Rejected" });
          }
        }
      );
    } catch (err) {
      resolve({ enabled: true, ok: false, status: err?.message || String(err) });
    }
  });
}

export async function syncBypassIp(rawIp, settings) {
  const cleanIp = isPublicIpv4(rawIp) ? rawIp.trim() : "";

  const [windows, cloudflare, chromeExt] = await Promise.all([
    syncLocalWindows(cleanIp, settings),
    syncCloudflareZeroTrust(cleanIp, settings),
    syncChromeExtension(cleanIp, settings)
  ]);

  const status = {
    ip: cleanIp,
    cidr: cleanIp ? `${cleanIp}/32` : "",
    ts: Date.now(),
    windows,
    cloudflare,
    chrome: chromeExt
  };

  try {
    await chrome.storage.local.set({
      lastSyncedBypassIp: cleanIp,
      lastBypassSyncStatus: status
    });
  } catch (_) {}

  return status;
}

export async function clearBypassIp(settings) {
  return syncBypassIp("", settings);
}
