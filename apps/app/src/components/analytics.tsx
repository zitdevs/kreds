"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

import { loadAnalytics, trackPageview } from "@/lib/analytics";

/**
 * Loads ZitDevs Analytics and reports each page view. Renders nothing, and does
 * nothing at all unless analytics was configured at build time.
 *
 * `usePathname` has no query string, so nothing the API appends on the way
 * back from a sign-in can reach analytics.
 */
export function Analytics() {
  const pathname = usePathname();

  useEffect(() => {
    loadAnalytics();
  }, []);

  useEffect(() => {
    trackPageview(pathname);
  }, [pathname]);

  return null;
}
