import { describe, expect, it } from "vitest";
import { decrypt, encrypt, safeEqual, sha256 } from "../src/lib/crypto.js";

const key = "a".repeat(64);

describe("crypto", () => {
  it("round-trips AES-GCM and uses a fresh IV", () => {
    const a = encrypt("gho_secret", key);
    const b = encrypt("gho_secret", key);
    expect(a).not.toBe(b);
    expect(decrypt(a, key)).toBe("gho_secret");
  });

  it("rejects tampered ciphertext", () => {
    const buf = Buffer.from(encrypt("gho_secret", key), "base64");
    buf[buf.length - 1]! ^= 1;
    expect(() => decrypt(buf.toString("base64"), key)).toThrow();
  });

  it("compares safely", () => {
    expect(safeEqual(sha256("x"), sha256("x"))).toBe(true);
    expect(safeEqual(sha256("x"), sha256("y"))).toBe(false);
    expect(safeEqual("short", "longer")).toBe(false);
  });
});
