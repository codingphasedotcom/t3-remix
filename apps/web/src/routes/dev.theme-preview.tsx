import { createFileRoute, notFound } from "@tanstack/react-router";

import { BoardThemePreview } from "../components/board/BoardThemePreview";

export const Route = createFileRoute("/dev/theme-preview")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: BoardThemePreview,
});
