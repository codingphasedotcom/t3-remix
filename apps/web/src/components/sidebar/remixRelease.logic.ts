import { CLI_RELEASES_PAGE_URL, newestCliReleaseVersion } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";

/** GitHub allows 60 anonymous API calls an hour; a few a day is plenty for releases. */
export const REMIX_RELEASE_CHECK_MS = 6 * 60 * 60 * 1000;

export interface RemixRelease {
  readonly version: string;
  readonly url: string;
}

const isRelease = (value: unknown): value is { tag_name: string; draft?: boolean } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { tag_name?: unknown }).tag_name === "string";

/** The newest stable release in a GitHub releases listing, when it is newer than this build. */
export function newerRemixRelease(releases: unknown, currentVersion: string): RemixRelease | null {
  if (!Array.isArray(releases)) return null;
  const latest = newestCliReleaseVersion(releases.filter(isRelease), "stable");
  if (latest === undefined || compareSemverVersions(latest, currentVersion) <= 0) return null;
  return { version: latest, url: `${CLI_RELEASES_PAGE_URL}/tag/v${latest}` };
}
