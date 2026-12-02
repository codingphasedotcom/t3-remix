# T3 Remix builds

T3 Remix is a fork of T3 Code. These are the fork's own build and release steps; keep them on
upstream merges.

## Building beside T3 Code

A plain build is named T3 Code and uses `~/.t3` and T3 Code's app ID, so installing it replaces
the official app and shares its database. Give a fork its own identity with these variables (in
the environment or the repository's `.env.local`): `T3CODE_DESKTOP_APP_ID`,
`T3CODE_DESKTOP_PRODUCT_NAME`, `T3CODE_DESKTOP_HOME_DIR` (the data folder in your home
directory), and `T3CODE_DESKTOP_USER_DATA_DIR` (the Electron profile folder);
`T3CODE_DESKTOP_ICON_PNG` swaps in a 1024px app icon. `vp run dist:desktop:remix` builds this
fork as T3 Remix with data in `~/.t3-remix`; its app ID keeps the name from when it was called
T3 Office, so macOS treats the renamed app as the same one. Leave
`GITHUB_REPOSITORY` unset so the build has no update feed and never replaces itself with
upstream. The `t3code://` link scheme stays shared, so an outside `t3code://` link may open
either app.

T3 Remix also ships its own `t3` server archives, which the "T3 Remix desktop builds" workflow
attaches to each release. `scripts/install.sh`, `t3 update`, desktop SSH environments, and the WSL
runtime download them because `CLI_RELEASE_REPOSITORY` in `packages/shared/src/cliRelease.ts` and
`repo` in `scripts/install.sh` name `codingphasedotcom/t3-remix`. Keep both on upstream merges,
or every server install silently goes back to T3 Code.

## Releases

Bump the version in `apps/desktop/package.json`, `apps/server/package.json`, `apps/web/package.json`,
and `packages/contracts/package.json`, push `main`, then run the "T3 Remix desktop builds" workflow
with `release_tag` set to that version, such as `v0.1.10`. It builds unsigned installers for macOS,
Windows, and Linux, attaches the `t3` server archives, and publishes the GitHub release.
