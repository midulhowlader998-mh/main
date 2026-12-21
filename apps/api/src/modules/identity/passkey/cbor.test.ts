import assert from "node:assert/strict";
import { test } from "node:test";
import { CborError, decodeCborExact, decodeCborPrefix } from "./cbor.ts";
import { encodeCbor } from "./test-authenticator.ts";

test("decodes ints, text, bytes, arrays and int/text-keyed maps", () => {
  assert.equal(decodeCborExact(Buffer.from([0x00]), 16), 0);
  assert.equal(decodeCborExact(Buffer.from([0x17]), 16), 23);
  assert.equal(decodeCborExact(Buffer.from([0x18, 0x64]), 16), 100);
  assert.equal(decodeCborExact(Buffer.from([0x20]), 16), -1);
  assert.equal(decodeCborExact(Buffer.from([0x38, 0x63]), 16), -100);
  assert.equal(decodeCborExact(encodeCbor("none"), 16), "none");
  const bytes = decodeCborExact(encodeCbor(Buffer.from([1, 2, 3])), 16);
  assert.deepEqual([...(bytes as Uint8Array)], [1, 2, 3]);
  const map = decodeCborExact(
    encodeCbor(new Map<number | string, never>([[1, 2 as never], ["fmt", "none" as never]])),
    64,
  ) as Map<number | string, unknown>;
  assert.equal(map.get(1), 2);
  assert.equal(map.get("fmt"), "none");
});

test("rejects indefinite lengths, tags, floats and simple values", () => {
  for (const hex of ["5f", "7f", "9f", "bf", "c0", "f4", "f6", "fa47c35000", "fb7ff0000000000000"]) {
    assert.throws(
      () => decodeCborExact(Buffer.from(hex, "hex"), 64), CborError, hex);
  }
});

test("rejects trailing bytes, truncation and oversized input", () => {
  assert.throws(() => decodeCborExact(Buffer.from([0x01, 0x02]), 16), CborError);
  assert.throws(() => decodeCborExact(Buffer.from([0x42, 0x01]), 16), CborError);
  assert.throws(() => decodeCborExact(Buffer.alloc(0), 16), CborError);
  assert.throws(() => decodeCborExact(Buffer.alloc(17), 16), CborError);
  // Length claim far beyond the input must fail before allocation.
  assert.throws(
    () => decodeCborExact(Buffer.from("5bffffffffffffffff", "hex"), 1024), CborError);
  assert.throws(
    () => decodeCborExact(Buffer.from("9bffffffffffffffff", "hex"), 1024), CborError);
});

test("rejects duplicate map keys and non-int/text keys", () => {
  // {1: 2, 1: 3}
  assert.throws(
    () => decodeCborExact(Buffer.from([0xa2, 0x01, 0x02, 0x01, 0x03]), 16), CborError);
  // {h'01': 2}
  assert.throws(
    () => decodeCborExact(Buffer.from([0xa1, 0x41, 0x01, 0x02]), 16), CborError);
});

test("rejects deep nesting and invalid UTF-8 text", () => {
  let deep = Buffer.from([0x01]);
  for (let i = 0; i < 40; i++) deep = Buffer.concat([Buffer.from([0x81]), deep]);
  assert.throws(() => decodeCborExact(deep, 1024), CborError);
  assert.throws(
    () => decodeCborExact(Buffer.from([0x62, 0xff, 0xfe]), 16), CborError);
});

test("prefix decode reports consumed bytes exactly", () => {
  const encoded = encodeCbor(new Map([["a", 1]]));
  const joined = Buffer.concat([encoded, Buffer.from([0x00])]);
  const { consumed } = decodeCborPrefix(joined, 64);
  assert.equal(consumed, encoded.length);
});
