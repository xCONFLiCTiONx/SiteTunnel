# SiteTunnel

**SiteTunnel is a Chrome extension that routes only your chosen website tabs through verified SOCKS5 or HTTPS proxies — or a local Cloudflare WARP proxy — without affecting the rest of your browser.**

Instead of forcing every tab and background app through a full-device VPN or trusting sketchy plain-HTTP proxies, SiteTunnel gives you strict tab-scoped isolation, live proxy scraping and speed benchmarking, a fail-closed kill switch, automatic disconnect when your last listed tab closes, and automatic IP bypass sync with xPrivacyGuard.

---

## Why SiteTunnel?

- **Full-system VPNs route everything** — slowing down unrelated tabs, local network tools, and streaming apps when you only need a proxy for one or two sites.
- **Static proxy lists die quickly** — manually hunting for working SOCKS5/HTTPS endpoints and testing latency wastes time.
- **Unencrypted proxies and leaks expose your traffic** — plain HTTP proxies, WebRTC leaks, and fail-open fallbacks can silently reveal your real IP.
- **SiteTunnel isolates only what you choose** — it routes listed tabs (and their subresources) through verified encrypted or SOCKS5 proxies, fails closed on drop, and disconnects cleanly the moment you close your last listed tab.

---

## Key Features

- **Strict Include-Only Tab Isolation** — Routes only your selected websites and subresources loaded inside those tabs (CDNs, media hosts, APIs, iframes). Unrelated tabs, `localhost`, LAN ranges, and infrastructure hosts always stay Direct.
- **Live Proxy Scraper & Speed Benchmark** — Fetches freshly checked SOCKS5 and HTTPS proxies from privacy-friendly regions (SG, SE, CH, NL, IS, NO, NZ, DE, CA, JP), scores them by uptime, latency, and anonymity, and benchmarks live round-trip speed to pick the fastest working endpoint.
- **Secure Protocols Only** — Strictly enforces **SOCKS5** and **HTTPS (TLS)** proxies; unencrypted plain HTTP and SOCKS4 proxies are blocked across scraping, manual entry, testing, and PAC routing.
- **Fail-Closed Kill Switch & WebRTC Protection** — Routes failed proxy connections to a discard blackhole (`127.0.0.1:9`) instead of leaking direct, and locks Chrome's WebRTC policy to `disable_non_proxied_udp` while connected.
- **Safe Lifecycle & On-Connect Rank Check** — Stays disconnected by default until you connect, automatically disconnects when the last listed tab closes, and checks your active proxy's live rank on connect with a one-click **Switch** prompt if quality drops.
- **xPrivacyGuard & Cloudflare Local Support** — Automatically syncs only the active proxy IP (`/32`) to xPrivacyGuard Windows or Cloudflare Zero Trust Split Tunnel Exclude to avoid double-tunneling, and also supports routing through a local Cloudflare WARP SOCKS5 proxy (`127.0.0.1:40000`).

---

## How It Works

1. **Include Your Sites** — Open any website you want tunneled, click the SiteTunnel toolbar icon, and press **+ Include Site**.
2. **Pick or Benchmark a Proxy** — Click **Fastest** to scrape and benchmark top SOCKS5/HTTPS proxies across your selected regions, pick a custom endpoint, or switch to **Cloudflare Local** mode.
3. **Connect with Tab Isolation** — Press **Connect**; SiteTunnel activates fail-closed PAC routing for your included tabs, enables WebRTC leak protection, and syncs the proxy IP bypass if enabled.
4. **Automatic Clean Teardown** — When you close your last included tab (or click **Disconnect**), SiteTunnel automatically disconnects, restores direct routing, and clears the temporary excluded IP.

---

## Privacy & Security

- **No Plain HTTP or SOCKS4** — Rejects unencrypted HTTP and legacy SOCKS4 proxies, plus private LAN/loopback IPs, at every stage.
- **Fail-Closed by Default** — If an active proxy goes down, listed tabs fail closed rather than silently falling back to your direct IP.
- **WebRTC Leak Guard** — Prevents non-proxied UDP WebRTC candidates from exposing your local or public IP while connected.
- **Local-First & Auditable** — All settings, site rules, and credentials stay in local Chrome storage with zero telemetry; licensed under GPL-3.0.

---

## How It Compares

| Capability | Typical Browser Proxy Extensions | SiteTunnel |
|---|---|---|
| **Routing Scope** | All browser traffic or leaky domain-only rules | Strict tab-scoped Include-Only + subresource capture |
| **Proxy Freshness** | Stale hardcoded lists or paid lock-in | Live multi-feed SOCKS5/HTTPS scraper + real latency benchmark |
| **Leak & Drop Safety** | Often fails open to your direct IP | Fail-closed kill switch + WebRTC UDP lock + auto-disconnect |
| **VPN Coexistence** | Double-tunnels with desktop VPNs | Auto-syncs single active `/32` proxy bypass with xPrivacyGuard |

---

## How the Proxy List Is Sourced & Ranked

SiteTunnel does not hardcode static proxy IPs. When you click **Scrape Fresh Proxies** or **Fastest**, `lib/scraper.js` fetches live JSON feeds from public, continuously updated GitHub-backed proxy lists via jsDelivr CDN (with fallback to `raw.githubusercontent.com`):

1. **Proxifly Free Proxy List** (`socks5` and `https` feeds)
2. **Vakhov Fresh Proxy List** (filtered strictly to `socks5=1` or `ssl=1` with uptime and latency history)

Feed domains (`cdn.jsdelivr.net`, `raw.githubusercontent.com`, `api.cloudflare.com`) stay Direct in the PAC script so scraping and bypass sync remain reliable. Candidates are validated for protocol and public IP, filtered by your chosen regions, deduplicated, ranked by anonymity/uptime/latency/corroboration, and optionally live-benchmarked against `www.cloudflare.com/cdn-cgi/trace`.

## Installation

1. Run `.\.build.ps1` to package and deploy the extension to `%LOCALAPPDATA%\xExtensions\SiteTunnel`.
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select `%LOCALAPPDATA%\xExtensions\SiteTunnel` (or the repository root).

## License

Licensed under the **GNU General Public License v3.0**. See [LICENSE](LICENSE) for details.
