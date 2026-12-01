import { describe, expect, it } from "vite-plus/test";

import { newerRemixRelease } from "./remixRelease.logic";

describe("newerRemixRelease", () => {
  const releases = [
    { tag_name: "v0.2.0", draft: true },
    { tag_name: "v0.1.11-nightly.20261130.1" },
    { tag_name: "v0.1.10" },
    { tag_name: "v0.1.9" },
  ];

  it("offers the newest published stable release, compared as versions", () => {
    expect(newerRemixRelease(releases, "0.1.9")).toEqual({
      version: "0.1.10",
      url: "https://github.com/codingphasedotcom/t3-remix/releases/tag/v0.1.10",
    });
  });

  it("offers nothing when this build is current or the listing is unreadable", () => {
    expect(newerRemixRelease(releases, "0.1.10")).toBeNull();
    expect(newerRemixRelease({ message: "API rate limit exceeded" }, "0.1.9")).toBeNull();
    expect(newerRemixRelease([{ name: "no tag" }], "0.1.9")).toBeNull();
  });
});
