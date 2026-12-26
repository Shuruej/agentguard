import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  canonicalizePath,
  hashPayload,
  matchRoute,
  normalizePathForForwarding,
  parseBody
} from "../src/detectors.js";

describe("property-based security invariants", () => {
  it("canonical path normalization is idempotent for ordinary path segments", () => {
    const segment = fc.stringMatching(/^[A-Za-z0-9_-]{1,24}$/);
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 8 }), (segments) => {
        const path = "/" + segments.join("/");
        const canonical = canonicalizePath(path);
        expect(canonicalizePath(canonical)).toBe(canonical);
      }),
      { numRuns: 1500 }
    );
  });

  it("preserves safe request-target paths exactly for upstream forwarding", () => {
    const segment = fc.stringMatching(/^[A-Za-z0-9_-]{1,24}$/);
    fc.assert(
      fc.property(
        fc.array(segment, { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        (segments, trailingSlash) => {
          const path = "/" + segments.join("/") + (trailingSlash ? "/" : "");
          expect(normalizePathForForwarding(path)).toBe(path);
        }
      ),
      { numRuns: 1500 }
    );
  });

  it("produces identical fingerprints for equivalent JSON object key orders", () => {
    const key = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,11}$/);
    const value = fc.oneof(
      fc.string(),
      fc.boolean(),
      fc.integer(),
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.constant(null)
    );
    fc.assert(
      fc.property(fc.dictionary(key, value, { minKeys: 1, maxKeys: 12 }), (record) => {
        const entries = Object.entries(record);
        const reversed = Object.fromEntries([...entries].reverse());
        const first = parseBody(Buffer.from(JSON.stringify(record)), "application/json");
        const second = parseBody(
          Buffer.from(JSON.stringify(reversed, null, 2)),
          "application/json"
        );
        expect(hashPayload(first)).toBe(hashPayload(second));
      }),
      { numRuns: 1200 }
    );
  });

  it("matches a route against its own canonicalized path", () => {
    const segment = fc.stringMatching(/^[A-Za-z0-9_-]{1,20}$/);
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 6 }), (segments) => {
        const path = "/" + segments.join("/");
        const matched = matchRoute("POST", path, [{ path, method: "POST" }]);
        expect(matched).not.toBeNull();
      }),
      { numRuns: 1000 }
    );
  });

  it("rejects nested encodings of traversal and path control delimiters", () => {
    const dangerous = fc.constantFrom(
      "%252e%252e",
      "%252f",
      "%255c",
      "%2500",
      "%253f",
      "%2523",
      "%25252f"
    );
    fc.assert(
      fc.property(dangerous, (encoded) => {
        expect(() => canonicalizePath("/safe/" + encoded + "/target")).toThrow();
      }),
      { numRuns: 200 }
    );
  });
});
