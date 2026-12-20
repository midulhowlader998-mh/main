/**
 * SSRF guard for outbound URLs (SEC-21). One implementation shared by
 * automation webhooks, mini-app manifests and automation config schema
 * so the private-range list cannot drift between copies again.
 *
 * Literal-host layer (this file, synchronous): https only, no embedded
 * credentials, and the hostname must not be loopback / private /
 * link-local / CGNAT / documentation / multicast / reserved — IPv4,
 * IPv6 (incl. IPv4-mapped, NAT64 and 6to4 embeddings), trailing-dot
 * and single-label internal names included. The WHATWG URL parser
 * already normalises hex/octal/decimal IPv4 forms to dotted quad.
 *
 * DNS layer: a public name can still resolve to a private address
 * (rebinding). assertResolvedHostSafe() resolves ALL addresses and
 * fails closed unless every one is public. A transport that actually
 * connects MUST call it (or pin the validated address) immediately
 * before connecting and re-validate every redirect hop with
 * assertSafeHttpsUrl + assertResolvedHostSafe — validating at
 * config-save time alone does not stop rebinding. No outbound
 * transport exists in this codebase yet; this is the contract it
 * must use.
 */
import { lookup } from "node:dns/promises";

export class UnsafeUrlError extends Error {
  constructor(reason) {
    super(reason);
    this.name = "UnsafeUrlError";
    this.code = "URL_INVALID";
  }
}

function parseIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  return octets.every((o) => o <= 255) ? octets : null;
}

/** True for every non-public IPv4 range (RFC 6890 special registries). */
export function isPrivateIpv4(octets) {
  const [a, b, c] = octets;
  return (
    a === 0 || // 0.0.0.0/8 "this host"
    a === 10 || // private
    (a === 100 && b >= 64 && b <= 127) || // 100.64/10 CGNAT
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local (cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 IETF special
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 192 && b === 88 && c === 99) || // 6to4 relay (deprecated)
    (a === 192 && b === 168) || // private
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast + reserved + broadcast
  );
}

/** Expand an IPv6 literal to 8 hextets, or null if malformed. */
export function parseIpv6(host) {
  let h = host.toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  const zone = h.indexOf("%");
  if (zone !== -1) h = h.slice(0, zone); // zone id never makes fe80:: public
  // Embedded IPv4 tail (::ffff:127.0.0.1) -> two hextets.
  const v4 = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (v4) {
    const octets = parseIpv4(v4[1]);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    h = `${h.slice(0, v4.index)}${hi}:${lo}`;
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const parse = (s) => (s === "" ? [] : s.split(":").map((x) => (/^[0-9a-f]{1,4}$/.test(x) ? parseInt(x, 16) : NaN)));
  let groups;
  if (halves.length === 2) {
    const left = parse(halves[0]);
    const right = parse(halves[1]);
    if (left.length + right.length > 7) return null;
    groups = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  } else {
    groups = parse(h);
    if (groups.length !== 8) return null;
  }
  return groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

const hextetsToIpv4 = (hi, lo) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];

/** True for every non-public IPv6 range, embeddings resolved. */
export function isPrivateIpv6(g) {
  const [a, b, c, d, e, f, hi, lo] = g;
  if (g.every((x) => x === 0)) return true; // :: unspecified
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0 && hi === 0 && lo === 1) return true; // ::1
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-translated ::ffff:0:a.b.c.d
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) return isPrivateIpv4(hextetsToIpv4(hi, lo));
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0xffff && f === 0) return isPrivateIpv4(hextetsToIpv4(hi, lo));
  // NAT64 well-known prefix 64:ff9b::/96 embeds the IPv4 target.
  if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) return isPrivateIpv4(hextetsToIpv4(hi, lo));
  // 6to4 2002::/16 embeds the IPv4 relay in hextets 2-3.
  if (a === 0x2002) return isPrivateIpv4(hextetsToIpv4(b, c));
  if (a === 0x100 && b === 0 && c === 0 && d === 0) return true; // 100::/64 discard
  if (a === 0x2001 && b === 0xdb8) return true; // documentation
  if (a === 0x2001 && b === 0) return true; // Teredo embeds an IPv4 endpoint
  if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((a & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/** True if a bare IP literal (v4 or v6, brackets optional) is non-public. */
export function isPrivateIp(ip) {
  if (typeof ip !== "string") return true;
  const v4 = parseIpv4(ip);
  if (v4) return isPrivateIpv4(v4);
  const v6 = parseIpv6(ip);
  if (v6) return isPrivateIpv6(v6);
  return true; // unparseable is never proven public
}

const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".invalid", ".test", ".example"];

/**
 * True if a hostname is internal/private by literal form. Trailing
 * dots are stripped first ("localhost." is still localhost), and a
 * single-label name ("intranet", "metadata") is internal by
 * definition — public hosts have a dot.
 */
export function isPrivateHostname(hostname) {
  if (typeof hostname !== "string" || hostname === "") return true;
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "") return true;
  if (host.includes(":")) return isPrivateIp(host); // IPv6 literal (URL strips brackets)
  const v4 = parseIpv4(host);
  if (v4) return isPrivateIpv4(v4);
  if (host === "localhost") return true;
  if (!host.includes(".")) return true;
  return INTERNAL_SUFFIXES.some((s) => host.endsWith(s));
}

/**
 * Parse + validate an outbound https URL. Returns the URL object.
 * Throws UnsafeUrlError with a reason that never echoes the input
 * (which may embed credentials) into logs/errors.
 */
export function assertSafeHttpsUrl(value) {
  if (typeof value !== "string" || value.length > 2048) {
    throw new UnsafeUrlError("URL must be a string of at most 2048 chars");
  }
  let u;
  try { u = new URL(value); } catch { throw new UnsafeUrlError("invalid URL"); }
  if (u.protocol !== "https:") throw new UnsafeUrlError("only https URLs are allowed");
  if (u.username || u.password) throw new UnsafeUrlError("URL must not embed credentials");
  if (isPrivateHostname(u.hostname)) {
    throw new UnsafeUrlError("URL host must not be private/loopback/internal");
  }
  return u;
}

export const isSafeHttpsUrl = (v) => {
  try { assertSafeHttpsUrl(v); return true; } catch { return false; }
};

/**
 * DNS-rebinding layer for the connecting transport: resolve every
 * A/AAAA record and fail closed unless all are public. `lookupFn`
 * is injectable for tests; the default is dns.lookup with
 * { all: true, verbatim: true } so no result is hidden by ordering.
 * Returns the validated address list (pin one of these to connect).
 */
export async function assertResolvedHostSafe(hostname, lookupFn = null) {
  const host = String(hostname ?? "").toLowerCase().replace(/\.+$/, "");
  if (isPrivateHostname(host)) throw new UnsafeUrlError("URL host must not be private/loopback/internal");
  if (parseIpv4(host) || host.includes(":")) return [{ address: host, family: host.includes(":") ? 6 : 4 }];
  const resolve = lookupFn ?? ((h) => lookup(h, { all: true, verbatim: true }));
  let records;
  try {
    records = await resolve(host);
  } catch {
    throw new UnsafeUrlError("URL host does not resolve");
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new UnsafeUrlError("URL host does not resolve");
  }
  for (const r of records) {
    if (!r || isPrivateIp(r.address)) {
      throw new UnsafeUrlError("URL host resolves to a private/loopback address");
    }
  }
  return records;
}

/** Full pre-connect check: literal guard + DNS guard, redirects included. */
export async function assertSafeOutboundUrl(value, lookupFn = null) {
  const u = assertSafeHttpsUrl(value);
  const addresses = await assertResolvedHostSafe(u.hostname, lookupFn);
  return { url: u, addresses };
}
