import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ValidationConfig } from "../src/config.js";

const mocks = vi.hoisted(() => ({
  dnsLookup: vi.fn(),
  httpRequest: vi.fn(),
  requestOptions: undefined as Record<string, unknown> | undefined
}));

vi.mock("node:dns/promises", () => ({ lookup: mocks.dnsLookup }));
vi.mock("node:http", () => ({ request: mocks.httpRequest }));

import { isGloballyRoutableAddress, runValidation } from "../src/validators.js";

const context = {
  routePath: "/payments",
  method: "POST",
  path: "/payments",
  agentId: "agent",
  identity: "verified_agent",
  headers: {},
  body: { amount: 10 },
  bodyText: "{\"amount\":10}",
  bodyBase64: null,
  contentType: "application/json",
  query: "",
  ts: Date.now()
};

const webhook: ValidationConfig = {
  action: "webhook",
  webhookUrl: "http://rebind.example.test/validate",
  timeoutMs: 1000
};

describe("webhook address validation and DNS pinning", () => {
  beforeEach(() => {
    mocks.dnsLookup.mockReset();
    mocks.httpRequest.mockReset();
    mocks.requestOptions = undefined;
    mocks.httpRequest.mockImplementation((options: Record<string, unknown>, callback: (response: EventEmitter & { statusCode: number }) => void) => {
      mocks.requestOptions = options;
      const request = new EventEmitter() as EventEmitter & {
        setTimeout: (timeout: number, listener?: () => void) => void;
        destroy: (error?: Error) => void;
        end: (body?: Buffer) => void;
      };
      request.setTimeout = () => {};
      request.destroy = (error?: Error) => { if (error) request.emit("error", error); };
      request.end = () => {
        const response = new EventEmitter() as EventEmitter & { statusCode: number };
        response.statusCode = 200;
        callback(response);
        queueMicrotask(() => {
          response.emit("data", Buffer.from("{\"allow\":true}"));
          response.emit("end");
        });
      };
      return request;
    });
  });

  it("rejects non-global IPv4 and IPv6 ranges while accepting public unicast addresses", () => {
    for (const address of [
      "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254",
      "172.16.0.1", "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.51.100.1",
      "203.0.113.1", "224.0.0.1", "240.0.0.1", "255.255.255.255",
      "::", "::1", "::ffff:127.0.0.1", "64:ff9b::1", "100::1", "fc00::1",
      "fd12:3456::1", "fe80::1", "ff02::1", "2001:0::1", "2001:2::1",
      "2001:db8::1", "2001:10::1", "2001:20::1", "2002::1", "3fff::1"
    ]) {
      expect(isGloballyRoutableAddress(address), address).toBe(false);
    }

    for (const address of [
      "1.1.1.1", "8.8.8.8", "93.184.216.34",
      "2001:4860:4860::8888", "2606:4700:4700::1111", "2a00:1450:4001:800::200e"
    ]) {
      expect(isGloballyRoutableAddress(address), address).toBe(true);
    }
  });

  it("rejects a hostname if any DNS answer is private, even when another answer is public", async () => {
    mocks.dnsLookup.mockResolvedValue([
      { address: "1.1.1.1", family: 4 },
      { address: "fe80::1", family: 6 }
    ]);
    const result = await runValidation(webhook, context, ["http://rebind.example.test"]);
    expect(result.allow).toBe(false);
    expect(result.detail).toContain("private, local, link-local or special-use");
    expect(mocks.httpRequest).not.toHaveBeenCalled();
  });

  it("pins the validated DNS answer so a later rebinding answer is never consulted", async () => {
    mocks.dnsLookup
      .mockResolvedValueOnce([{ address: "1.1.1.1", family: 4 }])
      .mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);

    const result = await runValidation(webhook, context, ["http://rebind.example.test"]);
    expect(result.allow).toBe(true);
    expect(mocks.dnsLookup).toHaveBeenCalledTimes(1);

    const options = mocks.requestOptions;
    expect(options).toBeDefined();
    expect(typeof options?.lookup).toBe("function");
    const lookup = options!.lookup as (
      hostname: string,
      lookupOptions: { all?: boolean; family?: number },
      callback: (...args: unknown[]) => void
    ) => void;

    const pinned = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      lookup("rebind.example.test", {}, (error, address, family) => {
        if (error) reject(error);
        else resolve({ address: address as string, family: family as number });
      });
    });
    expect(pinned).toEqual({ address: "1.1.1.1", family: 4 });
    expect(mocks.dnsLookup).toHaveBeenCalledTimes(1);
  });

  it("pins all validated public DNS answers for automatic IPv4/IPv6 connection fallback", async () => {
    const answers = [
      { address: "2606:4700:4700::1111", family: 6 },
      { address: "1.1.1.1", family: 4 }
    ];
    mocks.dnsLookup.mockResolvedValueOnce(answers);
    const result = await runValidation(webhook, context, ["http://rebind.example.test"]);
    expect(result.allow).toBe(true);
    const options = mocks.requestOptions;
    expect(options?.autoSelectFamily).toBe(true);
    const lookup = options!.lookup as (
      hostname: string,
      lookupOptions: { all?: boolean; family?: number },
      callback: (...args: unknown[]) => void
    ) => void;
    const pinned = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
      lookup("rebind.example.test", { all: true }, (error, addresses) => {
        if (error) reject(error);
        else resolve(addresses as Array<{ address: string; family: number }>);
      });
    });
    expect(pinned).toEqual(answers);
    expect(mocks.dnsLookup).toHaveBeenCalledTimes(1);
  });
});
