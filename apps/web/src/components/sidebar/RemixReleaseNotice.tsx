import { cliReleaseIndexPageUrl } from "@t3tools/shared/cliRelease";
import { DownloadIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { isElectron } from "../../env";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { newerRemixRelease, REMIX_RELEASE_CHECK_MS, type RemixRelease } from "./remixRelease.logic";

const DISMISSED_KEY = "t3remix:dismissed-release";

/**
 * T3 Remix builds are ad hoc signed, so they have no update feed and cannot install updates.
 * Instead, the desktop app tells you when a newer release is out and links to its download.
 */
export function RemixReleaseNotice() {
  return isElectron ? <RemixReleaseNoticeContent /> : null;
}

function RemixReleaseNoticeContent() {
  const state = useDesktopUpdateState();
  // A build with a working update feed already shows its own update pill.
  const currentVersion = state !== null && !state.enabled ? state.currentVersion : null;
  const [release, setRelease] = useState<RemixRelease | null>(null);
  const [dismissed, setDismissed] = useState(() => window.localStorage.getItem(DISMISSED_KEY));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls GitHub Releases, which lives outside React
  useEffect(() => {
    if (currentVersion === null) return;
    let cancelled = false;
    const check = async () => {
      try {
        const response = await fetch(cliReleaseIndexPageUrl(1), {
          headers: { accept: "application/vnd.github+json" },
        });
        if (!response.ok) return;
        const newer = newerRemixRelease(await response.json(), currentVersion);
        if (!cancelled) setRelease(newer);
      } catch {
        // Offline or rate limited: the next check tries again.
      }
    };
    void check();
    const interval = window.setInterval(() => void check(), REMIX_RELEASE_CHECK_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [currentVersion]);

  if (release === null || dismissed === release.version) return null;

  const dismiss = () => {
    window.localStorage.setItem(DISMISSED_KEY, release.version);
    setDismissed(release.version);
  };

  return (
    <div className="flex min-h-7 w-full shrink-0 items-center overflow-hidden rounded-lg bg-sidebar-control-surface text-2xs leading-4 font-medium text-sidebar-foreground">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left hover:bg-sidebar-row-hover"
              onClick={() => void openDesktopUpdateReleaseNotes(window.desktopBridge, release.url)}
            >
              <DownloadIcon className="size-3.5 shrink-0" />
              <span className="min-w-0 wrap-break-word">
                T3 Remix {release.version} is available
              </span>
            </button>
          }
        />
        <TooltipPopup side="top">
          Open the release to download the installer. Your companies and threads carry over.
        </TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={`Hide the T3 Remix ${release.version} notice`}
              className="mr-1 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-70 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={dismiss}
            >
              <XIcon className="size-3.5 shrink-0" />
            </button>
          }
        />
        <TooltipPopup side="top">Hide until the next release</TooltipPopup>
      </Tooltip>
    </div>
  );
}
