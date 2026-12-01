import { describe, expect, it } from "vitest";

import {
  CONSENT_STORAGE_KEY,
  CONSENT_VERSION,
  isClarityHost,
  readConsent,
  resolveConsent,
  sendsPrivacySignal,
  serializeConsent,
} from "./consent";

describe("stored consent", () => {
  it("lives under a namespaced key", () => {
    expect(CONSENT_STORAGE_KEY).toBe("kreds.consent");
  });

  it("round-trips a choice made under the current version", () => {
    const raw = serializeConsent("granted", new Date("2026-12-01T10:00:00Z"));
    expect(readConsent(raw)).toBe("granted");
    expect(readConsent(serializeConsent("denied", new Date()))).toBe("denied");
  });

  it("records the version and when the choice was made", () => {
    const raw = serializeConsent("denied", new Date("2026-12-01T10:00:00Z"));
    expect(JSON.parse(raw)).toEqual({
      version: CONSENT_VERSION,
      analytics: "denied",
      decidedAt: "2026-12-01T10:00:00.000Z",
    });
  });

  it("forgets a choice made under an older policy, so the visitor is asked again", () => {
    const raw = serializeConsent("granted", new Date(), CONSENT_VERSION);
    expect(readConsent(raw, CONSENT_VERSION + 1)).toBeNull();
  });

  it.each([
    ["nothing stored", null],
    ["not JSON", "granted"],
    ["a JSON primitive", "1"],
    ["an unknown choice", JSON.stringify({ version: CONSENT_VERSION, analytics: "maybe" })],
    ["no version", JSON.stringify({ analytics: "granted" })],
  ])("treats %s as undecided", (_label, raw) => {
    expect(readConsent(raw)).toBeNull();
  });
});

describe("browser privacy signals", () => {
  it("honours Global Privacy Control", () => {
    expect(sendsPrivacySignal({ globalPrivacyControl: true })).toBe(true);
  });

  it.each(["1", "yes"])("honours Do Not Track set to %s", (value) => {
    expect(sendsPrivacySignal({ doNotTrack: value })).toBe(true);
  });

  it.each([
    ["no signal at all", {}],
    ["GPC off", { globalPrivacyControl: false }],
    ["DNT explicitly off", { doNotTrack: "0" }],
    ["DNT unspecified", { doNotTrack: "unspecified" }],
    ["DNT null", { doNotTrack: null }],
  ])("does not invent a signal from %s", (_label, signals) => {
    expect(sendsPrivacySignal(signals)).toBe(false);
  });
});

describe("production hostnames", () => {
  const hosts = ["kreds.sh", "www.kreds.sh"];

  it.each(["kreds.sh", "www.kreds.sh", "KREDS.SH"])("allows %s", (hostname) => {
    expect(isClarityHost(hostname, hosts)).toBe(true);
  });

  it.each([
    "localhost",
    "127.0.0.1",
    "kreds-web-pr-12.up.railway.app",
    "evil-kreds.sh",
    "docs.kreds.sh",
  ])("refuses %s", (hostname) => {
    expect(isClarityHost(hostname, hosts)).toBe(false);
  });
});

describe("resolving what to do on page load", () => {
  it("asks when nothing is stored and the browser sends no signal", () => {
    expect(resolveConsent({ stored: null, privacySignal: false, productionHost: true })).toEqual({
      showBanner: true,
      loadClarity: false,
      choice: null,
    });
  });

  it("loads Clarity only after an accepted choice", () => {
    expect(
      resolveConsent({ stored: "granted", privacySignal: false, productionHost: true }),
    ).toEqual({ showBanner: false, loadClarity: true, choice: "granted" });
  });

  it("stays quiet after a rejection", () => {
    expect(
      resolveConsent({ stored: "denied", privacySignal: false, productionHost: true }),
    ).toEqual({
      showBanner: false,
      loadClarity: false,
      choice: "denied",
    });
  });

  it("treats a privacy signal as a rejection without asking, even over an older acceptance", () => {
    for (const stored of [null, "granted", "denied"] as const) {
      expect(resolveConsent({ stored, privacySignal: true, productionHost: true })).toEqual({
        showBanner: false,
        loadClarity: false,
        choice: "denied",
      });
    }
  });

  it("never loads Clarity off the production hostnames, whatever was chosen", () => {
    expect(
      resolveConsent({ stored: "granted", privacySignal: false, productionHost: false })
        .loadClarity,
    ).toBe(false);
  });

  it("still asks on previews and localhost, so the banner can be seen and tested there", () => {
    expect(
      resolveConsent({ stored: null, privacySignal: false, productionHost: false }).showBanner,
    ).toBe(true);
  });
});
