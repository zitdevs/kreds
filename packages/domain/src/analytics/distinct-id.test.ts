import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  ANALYTICS_DISTINCT_ID_MAX_LENGTH,
  deriveAnalyticsDistinctId,
  isAnalyticsDistinctId,
} from "./distinct-id.js";

const WEBSITE = "25cde335-408e-425b-be19-8b90ba66281c";
const PERSON = "8a6f1f0e-5b1a-4c7e-9a43-0d6b9b6f0001";

const nodeSha256 = (input: string) => new Uint8Array(createHash("sha256").update(input).digest());
const webSha256 = async (input: string) =>
  new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)));

describe("the analytics Distinct ID", () => {
  /**
   * Pinned, so a change to the derivation is a deliberate decision: every
   * profile the analytics side already holds is keyed by this value.
   */
  it("is a fixed function of the website and the ZitID user", async () => {
    expect(await deriveAnalyticsDistinctId(WEBSITE, PERSON, nodeSha256)).toBe(
      "kreds:e395d20e44176459bfef57508503bb84658c9fa3",
    );
  });

  it("is the same in Node and in a browser", async () => {
    expect(await deriveAnalyticsDistinctId(WEBSITE, PERSON, webSha256)).toBe(
      await deriveAnalyticsDistinctId(WEBSITE, PERSON, nodeSha256),
    );
  });

  it("ignores the case of either id", async () => {
    expect(
      await deriveAnalyticsDistinctId(WEBSITE.toUpperCase(), PERSON.toUpperCase(), nodeSha256),
    ).toBe(await deriveAnalyticsDistinctId(WEBSITE, PERSON, nodeSha256));
  });

  /** One person is a different visitor on a different website. */
  it("differs per website", async () => {
    const other = "5f7038a6-06ae-4b81-8366-864396ff8181";
    expect(await deriveAnalyticsDistinctId(other, PERSON, nodeSha256)).not.toBe(
      await deriveAnalyticsDistinctId(WEBSITE, PERSON, nodeSha256),
    );
  });

  it("fits the analytics limit and never contains either id", async () => {
    const id = (await deriveAnalyticsDistinctId(WEBSITE, PERSON, nodeSha256)) as string;
    expect(id.length).toBeLessThanOrEqual(ANALYTICS_DISTINCT_ID_MAX_LENGTH);
    expect(ANALYTICS_DISTINCT_ID_MAX_LENGTH).toBe(50);
    expect(id).not.toContain(PERSON);
    expect(id).not.toContain(WEBSITE);
    expect(isAnalyticsDistinctId(id)).toBe(true);
  });

  it("derives nothing from ids that are not UUIDs", async () => {
    expect(await deriveAnalyticsDistinctId(WEBSITE, "isaac", nodeSha256)).toBeNull();
    expect(await deriveAnalyticsDistinctId("site", PERSON, nodeSha256)).toBeNull();
  });
});

describe("recognising a Distinct ID", () => {
  it("refuses anything that is not one", () => {
    expect(isAnalyticsDistinctId("isaac@example.com")).toBe(false);
    expect(isAnalyticsDistinctId(PERSON)).toBe(false);
    expect(isAnalyticsDistinctId("kreds:XYZ")).toBe(false);
    expect(isAnalyticsDistinctId(`kreds:${"a".repeat(41)}`)).toBe(false);
    expect(isAnalyticsDistinctId(undefined)).toBe(false);
  });
});
