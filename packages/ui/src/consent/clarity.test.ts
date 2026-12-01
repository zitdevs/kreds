import { describe, expect, it } from "vitest";

import { clarityCookieExpiries, grantClarity, loadClarity, withdrawClarity } from "./clarity";

interface FakeScript {
  async?: boolean;
  src?: string;
  id?: string;
}

function fakeDocument() {
  const appended: FakeScript[] = [];
  const byId = new Map<string, FakeScript>();
  return {
    appended,
    doc: {
      createElement: (_tag: "script"): FakeScript => ({}),
      getElementById: (id: string) => byId.get(id) ?? null,
      head: {
        appendChild: (node: FakeScript) => {
          appended.push(node);
          if (node.id) byId.set(node.id, node);
          return node;
        },
      },
    },
  };
}

describe("loading Clarity", () => {
  it("injects Clarity's tag for the project, asynchronously", () => {
    const { doc, appended } = fakeDocument();
    const win: { clarity?: (...args: unknown[]) => void } = {};

    loadClarity("abc123", { document: doc, window: win });

    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({ async: true, src: "https://www.clarity.ms/tag/abc123" });
  });

  it("defines the queue stub first, because the tag calls window.clarity on its first line", () => {
    const { doc } = fakeDocument();
    const win: { clarity?: ((...args: unknown[]) => void) & { q?: unknown[][] } } = {};

    loadClarity("abc123", { document: doc, window: win });

    expect(typeof win.clarity).toBe("function");
  });

  it("is idempotent, so reopening the settings and accepting twice loads one tag", () => {
    const { doc, appended } = fakeDocument();
    const win = {};

    loadClarity("abc123", { document: doc, window: win });
    loadClarity("abc123", { document: doc, window: win });

    expect(appended).toHaveLength(1);
  });

  it("does nothing without a project id", () => {
    const { doc, appended } = fakeDocument();
    loadClarity("", { document: doc, window: {} });
    expect(appended).toHaveLength(0);
  });
});

describe("the Consent API calls", () => {
  function recorder() {
    const calls: unknown[][] = [];
    return { calls, win: { clarity: (...args: unknown[]) => void calls.push(args) } };
  }

  it("grants analytics storage and keeps ad storage denied", () => {
    const { calls, win } = recorder();
    grantClarity(win);
    expect(calls).toEqual([["consentv2", { ad_Storage: "denied", analytics_Storage: "granted" }]]);
  });

  it("on withdrawal denies both storages, then erases Clarity's cookies", () => {
    const { calls, win } = recorder();
    withdrawClarity(win);
    expect(calls).toEqual([
      ["consentv2", { ad_Storage: "denied", analytics_Storage: "denied" }],
      ["consent", false],
    ]);
  });

  it("withdrawal is a no-op when Clarity never loaded", () => {
    expect(() => withdrawClarity({})).not.toThrow();
  });
});

describe("expiring Clarity's first-party cookies", () => {
  it("expires _clck and _clsk host-only and on every parent domain", () => {
    const expiries = clarityCookieExpiries("www.kreds.sh");

    for (const name of ["_clck", "_clsk"]) {
      expect(expiries).toContain(`${name}=; Max-Age=0; Path=/`);
      expect(expiries).toContain(`${name}=; Max-Age=0; Path=/; Domain=www.kreds.sh`);
      expect(expiries).toContain(`${name}=; Max-Age=0; Path=/; Domain=kreds.sh`);
    }
  });

  it("never tries to set a cookie on a bare public suffix", () => {
    const expiries = clarityCookieExpiries("docs.kreds.sh");
    expect(expiries.some((cookie) => cookie.endsWith("Domain=sh"))).toBe(false);
  });

  it("handles a single-label host such as localhost", () => {
    expect(clarityCookieExpiries("localhost")).toEqual([
      "_clck=; Max-Age=0; Path=/",
      "_clsk=; Max-Age=0; Path=/",
    ]);
  });
});
