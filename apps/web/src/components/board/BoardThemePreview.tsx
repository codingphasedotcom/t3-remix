import { BUILT_IN_THEMES } from "@t3tools/shared/themePalettes";
import {
  KanbanSquareIcon,
  LayoutDashboardIcon,
  MoonIcon,
  RotateCcwIcon,
  SunIcon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { isElectron } from "../../env";
import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useEnvironmentThemeDefinitions } from "../../hooks/useEnvironmentTheme";
import { refreshTheme, syncBrowserChromeTheme, useTheme } from "../../hooks/useTheme";
import {
  THEME_PREVIEW_ID,
  applyThemePalette,
  getThemeDefinition,
  getThemeModes,
  type ThemeAppearance,
} from "../../themePalette";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { agentById } from "./board.logic";
import { BoardColumns } from "./BoardColumns";
import { CompanyLimitBanner, MissionBanner, type RunBoardCommand } from "./BoardPage";
import {
  COMPANY_STYLES,
  DEFAULT_COMPANY_STYLE,
  getCompanyStyle,
  paintCompanyStyle,
  useCompanyStyle,
  type CompanyStyle,
} from "./companyStyle";
import { DashboardContent } from "./DashboardView";
import { PREVIEW_SCENARIOS, previewBoard, type PreviewScenario } from "./dashboardPreviewData";
import { RemixButton, RemixPage, RemixTab } from "./RemixSurface";

/** The standard theme paints no theme id; this stands in for it in the picker. */
const STANDARD_THEME_ID = "__standard";

const VIEWS = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboardIcon },
  { id: "board", label: "Board", icon: KanbanSquareIcon },
] as const;

type PreviewView = (typeof VIEWS)[number]["id"];

const PREVIEW_HOME = { title: "paper-plane", workspaceRoot: "~/projects/paper-plane" };
const ignoreCommand: RunBoardCommand = () => Promise.resolve(null);

const APPEARANCES = [
  { mode: "light", label: "Light", icon: SunIcon },
  { mode: "dark", label: "Dark", icon: MoonIcon },
] as const;

// The pickers read what the document paints, so they stay true when the theme editor, Settings,
// or another window repaints it.
function subscribeToPaintedTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme-id", "data-remix-style"],
  });
  return () => observer.disconnect();
}

const readPaintedThemeId = () => document.documentElement.dataset.themeId || STANDARD_THEME_ID;
const readPaintedAppearance = (): ThemeAppearance =>
  document.documentElement.classList.contains("dark") ? "dark" : "light";
const readPaintedStyle = (): CompanyStyle =>
  COMPANY_STYLES.find((style) => style.id === document.documentElement.dataset.remixStyle)?.id ??
  DEFAULT_COMPANY_STYLE;

/** Paints a theme on the page without saving it, the way choosing it in Settings would. */
function paintTheme(themeId: string, appearance: ThemeAppearance) {
  const definition = themeId === STANDARD_THEME_ID ? null : getThemeDefinition(themeId);
  const mode =
    definition === null || getThemeModes(definition).includes(appearance)
      ? appearance
      : definition.appearance;
  // A preference with no definition, such as "dark", paints the standard theme.
  applyThemePalette(definition?.id ?? mode, mode);
  document.documentElement.classList.toggle("dark", mode === "dark");
  syncBrowserChromeTheme();
}

/** Puts the saved theme and company style back. An open theme editor's draft stays. */
function restoreSavedLook(preserveEditorDraft: boolean) {
  refreshTheme({ preservePreview: preserveEditorDraft });
  paintCompanyStyle(getCompanyStyle());
}

function useThemeOptions() {
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  const seen = new Set<string>();
  return [
    { id: STANDARD_THEME_ID, label: "T3 Code" },
    ...[...BUILT_IN_THEMES, ...customThemes, ...environmentThemes].filter((definition) => {
      if (seen.has(definition.id)) return false;
      seen.add(definition.id);
      return true;
    }),
  ];
}

/** Dev only: the company dashboard and board on made-up data, in any style and theme, unsaved. */
export function BoardThemePreview() {
  const paintedThemeId = useSyncExternalStore(subscribeToPaintedTheme, readPaintedThemeId);
  const appearance = useSyncExternalStore(subscribeToPaintedTheme, readPaintedAppearance);
  const style = useSyncExternalStore(subscribeToPaintedTheme, readPaintedStyle);
  const savedStyle = useCompanyStyle();
  const { theme, themeHalves, resolvedTheme } = useTheme();
  const themeOptions = useThemeOptions();
  const [view, setView] = useState<PreviewView>("dashboard");
  const [scenario, setScenario] = useState<PreviewScenario>("busy");
  const [now] = useState(() => new Date());
  const board = previewBoard(scenario, now);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the saved theme and company style back on the document when the page closes
  useEffect(() => () => restoreSavedLook(true), []);

  const editorDraft = paintedThemeId === THEME_PREVIEW_ID;
  const paintedDefinition = getThemeDefinition(paintedThemeId);
  const modes = paintedDefinition === null ? ["light", "dark"] : getThemeModes(paintedDefinition);
  const savedThemeId =
    getThemeDefinition(themeHalves?.[resolvedTheme] ?? theme)?.id ?? STANDARD_THEME_ID;
  const showingSaved =
    paintedThemeId === savedThemeId && appearance === resolvedTheme && style === savedStyle;
  const ignore = () => {};
  const company = board.snapshot.company;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none isolate">
      <RemixPage>
        <WorkspacePageHeader electron={isElectron}>
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-1">
            <span className="shrink-0 text-sm font-semibold">Theme preview</span>
            <nav aria-label="Preview view" className="flex shrink-0 gap-1.5">
              {VIEWS.map(({ id, label, icon: Icon }) => (
                <RemixTab
                  key={id}
                  active={view === id}
                  icon={<Icon />}
                  label={label}
                  onClick={() => setView(id)}
                />
              ))}
            </nav>
            <div role="group" aria-label="Company style" className="flex shrink-0 gap-1.5">
              {COMPANY_STYLES.map((option) => (
                <RemixButton
                  key={option.id}
                  size="sm"
                  variant={style === option.id ? "active" : "paper"}
                  aria-pressed={style === option.id}
                  onClick={() => paintCompanyStyle(option.id)}
                >
                  {option.label}
                </RemixButton>
              ))}
            </div>
            <Select
              value={paintedThemeId}
              onValueChange={(themeId) => {
                if (themeId !== null) paintTheme(themeId, appearance);
              }}
            >
              <SelectTrigger aria-label="Theme" size="sm" className="w-48">
                <SelectValue>
                  {editorDraft
                    ? "Theme editor draft"
                    : (themeOptions.find((option) => option.id === paintedThemeId)?.label ??
                      paintedThemeId)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {themeOptions.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <div role="group" aria-label="Appearance" className="flex shrink-0 gap-1.5">
              {APPEARANCES.map(({ mode, label, icon: Icon }) => (
                <RemixButton
                  key={mode}
                  size="sm"
                  variant={appearance === mode ? "active" : "paper"}
                  aria-pressed={appearance === mode}
                  disabled={editorDraft || !modes.includes(mode)}
                  onClick={() => paintTheme(paintedThemeId, mode)}
                >
                  <Icon />
                  {label}
                </RemixButton>
              ))}
            </div>
            <Select
              value={scenario}
              onValueChange={(next) => {
                if (next !== null) setScenario(next);
              }}
            >
              <SelectTrigger aria-label="Data" size="sm" className="w-44">
                <SelectValue>
                  {PREVIEW_SCENARIOS.find((option) => option.id === scenario)?.label}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {PREVIEW_SCENARIOS.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {showingSaved || editorDraft ? null : (
              <RemixButton size="sm" onClick={() => restoreSavedLook(false)}>
                <RotateCcwIcon />
                Back to my settings
              </RemixButton>
            )}
          </div>
        </WorkspacePageHeader>
        {view === "board" ? (
          <>
            {company === null ? null : (
              <MissionBanner
                company={company}
                ceo={agentById(board.snapshot.agents, company.ceoAgentId)}
                home={PREVIEW_HOME}
              />
            )}
            <CompanyLimitBanner snapshot={board.snapshot} />
            <BoardColumns
              snapshot={board.snapshot}
              canOperate
              runCommand={ignoreCommand}
              onOpenCard={ignore}
            />
          </>
        ) : (
          <DashboardContent
            snapshot={board.snapshot}
            dashboard={board.dashboard}
            worktrees={board.worktrees}
            error={board.error}
            canOperate
            onOpenCard={ignore}
            onOpenBoard={ignore}
            onOpenOrgChart={ignore}
            onNewTask={ignore}
            onOpenWorktrees={ignore}
            onOpenThread={ignore}
          />
        )}
      </RemixPage>
    </SidebarInset>
  );
}
