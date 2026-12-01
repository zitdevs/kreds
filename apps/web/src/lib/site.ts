export const site = {
  name: "Kreds",
  domain: "kreds.sh",
  url: "https://kreds.sh",
  tagline: "The currency of open-source contribution.",
  // Kept to about 160 characters so search results show the whole thing,
  // differentiating clause included.
  description:
    "Merged PRs and resolved issues in public open-source repos create KRED; reviews circulate it. All verified work earns points, but private work never earns KRED.",
  author: "ZitDevs",
  authorUrl: "https://zitdevs.com",
} as const;

/**
 * Self-hosted Umami, on analytics.zitdevs.com, so a separate origin from this
 * site. Cookieless: it stores nothing on the visitor's device, which is why it
 * sits outside the consent banner. It is not data-free, though: each beacon
 * still carries the visitor's IP address and user agent to our server, where
 * Umami derives a country and a session hash from them. `data-do-not-track`
 * on the tag stops the beacon entirely when the browser sends Do Not Track.
 *
 * `domains` scopes collection to the production hostname: without it, every
 * page load on the Railway preview URL and on localhost lands in the same
 * dashboard and quietly inflates the numbers.
 */
export const analytics = {
  src: "https://analytics.zitdevs.com/script.js",
  origin: "https://analytics.zitdevs.com",
  websiteId: "25cde335-408e-425b-be19-8b90ba66281c",
  domains: "kreds.sh",
} as const;

/**
 * Microsoft Clarity: heatmaps and session replay.
 *
 * Unlike Umami this is NOT cookieless: the loader declares `_clck` plus the
 * Microsoft Advertising identifiers `_uetmsclkid` and `_uetvid`, all with a
 * 365-day expiry, and `content: true` means the DOM is captured for replay.
 * So it never loads until the visitor accepts the cookie banner
 * (`CookieConsent` in @kreds/ui), and ad storage is always signalled as
 * denied. Configure masking before the app itself (real handles, real team
 * data) is ever recorded.
 *
 * `hosts` are exact hostnames. Previews and localhost never load Clarity, so
 * they cannot pollute the recordings.
 */
export const clarity = {
  projectId: "y64elrildm",
  hosts: ["kreds.sh", "www.kreds.sh"],
} as const;

export const links = {
  github: "https://github.com/zitdevs/kreds",
  discussions: "https://github.com/zitdevs/kreds/discussions",
  issues: "https://github.com/zitdevs/kreds/issues",
  goodFirstIssue: "https://github.com/zitdevs/kreds/labels/good%20first%20issue",
  license: "https://github.com/zitdevs/kreds/blob/main/LICENSE",

  /**
   * Documentation lives on its own origin now. These are absolute because they
   * leave this app entirely.
   */
  docs: "https://docs.kreds.sh",
  licenseDoc: "https://docs.kreds.sh/legal/licensing",
  selfHosting: "https://docs.kreds.sh/getting-started/self-hosting",
  rules: "https://docs.kreds.sh/economy/kreds-rules",
  constitution: "https://docs.kreds.sh/economy/constitution",
  contributionRules: "https://docs.kreds.sh/economy/contribution-rules",
  architecture: "https://docs.kreds.sh/architecture/core-and-network",
  trademarks: "https://docs.kreds.sh/legal/trademarks",
  privacy: "https://docs.kreds.sh/legal/privacy",

  contributing: "https://github.com/zitdevs/kreds/blob/main/.github/CONTRIBUTING.md",
  changelog: "https://github.com/zitdevs/kreds/blob/main/CHANGELOG.md",
  sponsors: "https://github.com/sponsors/zitdevs",
  contact: "mailto:contact@zitdevs.com",
} as const;

/**
 * How value moves. Sourced from the public economic policy (rules v0.4) in
 * zitdevs/kreds-laws. Never invented here, and never restated from memory.
 *
 * The split is the point, and it is Law III: shipping *creates* value, reviewing
 * *circulates* it. A review is paid by the author out of existing KRED, so two
 * accounts reviewing each other cannot print supply.
 */
export const minted = [
  {
    action: "Pull request merged to main",
    value: "5 to 35",
    note: "issued from the Central Bank reserve, scaled by quality score",
  },
] as const;

export const transferred = [
  {
    action: "Code review",
    value: "5 to 40",
    note: "paid by the pull request author, less a 2% protocol fee",
  },
] as const;

/** A separate system. Never converts to KRED, in either direction, per Law XXVI. */
export const points = [
  { action: "Merged pull request", value: "10 to 50 pts" },
  { action: "Code review", value: "10 to 60 pts" },
  { action: "Issue resolved", value: "5 to 20 pts" },
] as const;

/** Worth nothing, on purpose. */
export const worthless = [
  "Reviewing your own pull request",
  "Reviews from bots and AI agents",
  "Reviews submitted after the merge",
] as const;
