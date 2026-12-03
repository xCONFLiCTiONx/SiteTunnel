# SiteTunnel

**SiteTunnel** is a Manifest V3 Chrome extension for routing selected website tabs through verified **SOCKS5** and **HTTPS** proxies (with optional **Cloudflare Local Proxy** support), built around strict **Include-Only** tab isolation, automatic disconnect on last tab close, and automatic **xPrivacyGuard** exclude-IP synchronization.

## Key Features

- **Secure Protocols Only**: Supports **SOCKS5** and **HTTPS (TLS)** proxies. Unencrypted plain HTTP (`PROXY`) and SOCKS4 proxies are strictly blocked across scraping, manual entry, testing, and PAC generation.
- **Live Free Proxy Scraper & Auto-Benchmark**: Fetches freshly checked SOCKS5/HTTPS proxies from privacy-friendly regions (Singapore, Sweden, Switzerland, Netherlands, Iceland, Norway, New Zealand, Germany, Canada, Japan), scores them by uptime/latency/anonymity, and benchmarks live connectivity through Chrome to pick the fastest working endpoint.
- **Strict Include-Only Tab Isolation (Default)**: Only listed websites and subresources loaded inside their tabs (CDNs, media hosts, APIs, iframes) are routed through the proxy. Unrelated background tabs, localhost, LAN ranges, and the proxy server itself always stay Direct.
- **Safe Lifecycle**:
  - **Manual Connect by Default**: Never auto-connects on browser startup or navigation unless you explicitly enable **Auto-Connect** in Settings.
  - **Auto-Disconnect on Last Tab Close**: Scans all open Chrome windows whenever a tab closes or navigates away. Stays connected while any listed tab remains open, and completely disconnects (plus clears the excluded IP) the moment the last listed tab closes.
  - **Fail-Closed Killswitch + WebRTC Leak Protection**: Routes failed proxy connections to discard port `127.0.0.1:9` instead of leaking direct, and sets Chrome's WebRTC policy to `disable_non_proxied_udp` while connected.
  - **On-Connect Proxy Rank Check**: Once every time you connect (never polling continuously), checks your selected proxy against the live feeds and warns you (with a 1-click **Switch** button, or optional automatic switch in Settings) if its rank dropped, uptime fell below 65%, or it dropped off the live feeds.
- **xPrivacyGuard & Cloudflare Exclude Auto-Sync**:
  - Automatically excludes **only the single active proxy IP (`/32`)** so Cloudflare Zero Trust / xPrivacyGuard does not double-tunnel your proxy traffic.
  - Switching proxies replaces the previous IP immediately; disconnecting removes it completely so stale IPs never accumulate.
  - Supports **xPrivacyGuard Windows** (`http://127.0.0.1:47910/api/sitetunnel-bypass`), optional **Cloudflare Zero Trust Split Tunnel Exclude** (covering Windows WARP and Android), and **1-Click Copy `IP/32`** for manual use.
- **Optional Cloudflare Local Proxy Mode**: Keeps full support for `127.0.0.1:40000` (`SOCKS5`) whenever you prefer routing selected tabs through your local Cloudflare WARP client.

## How the Proxy List Is Sourced & Ranked

SiteTunnel does **not** hardcode static proxy IPs. Every time you click **Scrape Fresh Proxies** or **Find Fastest**, [`lib/scraper.js`](lib/scraper.js) fetches live JSON feeds directly from public, continuously updated GitHub-backed proxy repositories via **jsDelivr CDN** (with automatic fallback to `raw.githubusercontent.com` if jsDelivr is unreachable):

1. **Proxifly Free Proxy List** (updated every ~5 minutes):
   - `proxifly/free-proxy-list` — `proxies/protocols/socks5/data.json`
   - `proxifly/free-proxy-list` — `proxies/protocols/https/data.json`
2. **Vakhov Fresh Proxy List** (includes check history, uptime ratio, and latency):
   - `vakhov/fresh-proxy-list` — `proxylist.json` (filtered strictly to entries with `socks5=1` or `ssl=1`)

> Note: Feed domains (`cdn.jsdelivr.net`, `raw.githubusercontent.com`, `api.cloudflare.com`) are always kept Direct in the PAC script so scraping and sync work reliably even behind strict DNS filters (such as AdGuard Home or Cloudflare Zero Trust).

### Filtering & Scoring Pipeline

1. **Strict Protocol & IP Validation**: Rejects any plain `http`, `socks4`, invalid port, loopback, private LAN (RFC1918), or link-local IP.
2. **Region Filtering**: Keeps only proxies whose geolocation country code matches your selected region chips (defaults to `SG`, `SE`, `CH`, `NL`, `IS`, `NO`, `NZ`, `DE`, `CA`, `JP`).
3. **Deduplication & Ranking**: Deduplicates by `protocol://ip:port` and computes a rank score based on:
   - Protocol (`HTTPS` / `SOCKS5`)
   - Anonymity level (`elite` > `anonymous` > `standard`)
   - Historical uptime percentage (`checks_up / total`)
   - Reported response latency (`delay`)
   - Multi-source corroboration (appearing in more than one feed)
4. **Live Verification / Benchmark**: When you click **Test** or **Find Fastest / Benchmark Top 10**, SiteTunnel temporarily applies a fail-closed test PAC routing only `www.cloudflare.com/cdn-cgi/trace` through the candidate proxy (temporarily bypassing its IP in xPrivacyGuard Windows if enabled), measures actual round-trip latency in milliseconds, verifies the real exit IP/country, and restores your previous proxy state immediately.

## Installation (Unpacked)

1. Run `.\.build.ps1` to deploy the extension to `%LOCALAPPDATA%\xExtensions\SiteTunnel`.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** -> select `%LOCALAPPDATA%\xExtensions\SiteTunnel`.
