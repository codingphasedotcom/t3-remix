import { CLI_RELEASES_PAGE_URL } from "@t3tools/shared/cliRelease";
import { ExternalLinkIcon } from "lucide-react";

import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

/** Where a T3 Remix build, which has no update feed, gets its new versions. */
export function RemixReleasesRow() {
  const state = useDesktopUpdateState();
  if (state === null || state.enabled) return null;
  return (
    <SettingsRow
      title="New versions"
      description="T3 Remix doesn't install updates itself. The sidebar tells you when a new release is out, and your companies and threads carry over when you install it."
      control={
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void openDesktopUpdateReleaseNotes(window.desktopBridge, CLI_RELEASES_PAGE_URL)
          }
        >
          <ExternalLinkIcon />
          Releases
        </Button>
      }
    />
  );
}
