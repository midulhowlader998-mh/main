import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertResolvedHostSafe, assertSafeHttpsUrl, assertSafeOutboundUrl,
  isPrivateHostname, isPrivateIp, isSafeHttpsUrl,
} from "../url-safety.js";

test("SEC-21: every probe-proven bypass is refused", () => {
  for (const url of [
    "https://localhost./", // trailing dot
    "https://localhost/",
    "https://foo.localhost/",
    "https://[fe80::1]/", // link-local
    "https://[fd00::1]/", // unique-local
    "https://[fc00::1]/",
    "https://[::]/", // unspecified
    "https://[::1]/",
    "https://100.64.0.1/", // CGNAT
    "https://100.127.255.255/",
    "https://[::ffff:127.0.0.1]/", // IPv4-mapped loopback
    "https://[::ffff:10.0.0.1]/",
    "https://[64:ff9b::a9fe:a9fe]/", // NAT64 -> 169.254.169.254 metadata
    "https://[2002:7f00:1::]/", // 6to4 -> 127.0.0.1
    "https://169.254.169.254/latest/meta-data/",
    "https://10.1.2.3/", "https://172.16.0.1/", "https://172.31.255.255/",
    "https://192.168.1.1/", "https://0.0.0.0/", "https://127.0.0.1/",
    "https://2130706433/", // decimal loopback (parser normalises)
    "https://0x7f000001/", // hex loopback
    "https://0177.0.0.1/", // octal loopback
    "https://intranet/", // single-label internal name
    "https://metadata.google.internal/",
    "https://service.local/", "https://host.home.arpa/",
    "https://224.0.0.1/", "https://255.255.255.255/",
    "https://192.0.2.1/", "https://198.51.100.1/", "https://203.0.113.1/",
    "https://198.18.0.1/", "https://[2001:db8::1]/", "https://[ff02::1]/",
    "http://example.com/", "file:///etc/passwd", "javascript:alert(1)",
    "https://user:pass@example.com/", "https://example.com@127.0.0.1/",
    "not a url", "", 42, null,
  ]) {
    assert.equal(isSafeHttpsUrl(url), false, String(url));
  }
});

test("SEC-21: genuinely public https URLs pass", () => {
  for (const url of [
    "https://example.com/hook",
    "https://hooks.example.co.uk:8443/a?b=c",
    "https://8.8.8.8/",
    "https://172.32.0.1/", // just outside 172.16/12
    "https://100.128.0.1/", // just outside CGNAT
    "https://[2606:4700:4700::1111]/",
    "https://[::ffff:8.8.8.8]/", // mapped public stays public
  ]) {
    assert.equal(isSafeHttpsUrl(url), true, url);
    assert.equal(assertSafeHttpsUrl(url).protocol, "https:");
  }
});

test("SEC-21: error never echoes the URL or its credentials", () => {
  assert.throws(
    () => assertSafeHttpsUrl("https://user:s3cr3t-value@127.0.0.1/"),
    (err) => !err.message.includes("s3cr3t-value") && !err.message.includes("127.0.0.1"),
  );
});

test("SEC-21: isPrivateIp / isPrivateHostname primitives", () => {
  assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateIp("fe80::1%eth0"), true);
  assert.equal(isPrivateIp("8.8.4.4"), false);
  assert.equal(isPrivateIp("garbage"), true, "unparseable is never proven public");
  assert.equal(isPrivateHostname("EXAMPLE.COM."), false);
  assert.equal(isPrivateHostname("localhost.."), true);
});

test("SEC-21: DNS layer fails closed on rebinding to private addresses", async () => {
  const rebinding = async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }];
  await assert.rejects(() => assertResolvedHostSafe("hooks.example.com", rebinding), /private/);
  await assert.rejects(() => assertSafeOutboundUrl("https://hooks.example.com/", rebinding), /private/);

  const v6Private = async () => [{ address: "fd00::1", family: 6 }];
  await assert.rejects(() => assertResolvedHostSafe("hooks.example.com", v6Private), /private/);

  const empty = async () => [];
  await assert.rejects(() => assertResolvedHostSafe("hooks.example.com", empty), /does not resolve/);
  const boom = async () => { throw new Error("NXDOMAIN"); };
  await assert.rejects(() => assertResolvedHostSafe("hooks.example.com", boom), /does not resolve/);

  const good = async () => [{ address: "93.184.216.34", family: 4 }, { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }];
  const { url, addresses } = await assertSafeOutboundUrl("https://hooks.example.com/x", good);
  assert.equal(url.hostname, "hooks.example.com");
  assert.equal(addresses.length, 2);
});
