import { useGT } from "gt-react";

import {
  COMPANY_STYLES,
  DEFAULT_COMPANY_STYLE,
  setCompanyStyle,
  useCompanyStyle,
  type CompanyStyle,
} from "../board/companyStyle";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function CompanyStyleRow() {
  const style = useCompanyStyle();
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const styleLabel = (id: CompanyStyle) =>
    id === "glass"
      ? gt("Glass", { $context: "company style: frosted panels" })
      : gt("Cartoon", { $context: "company style: outlined stickers" });
  return (
    <SettingsRow
      {...searchableSetting("company-style")}
      description={gt(
        "How companies look: the board, dashboard, org chart, and their dialogs. Glass is frosted panels with bright color; Cartoon is outlined stickers. Both follow light and dark mode.",
      )}
      resetAction={
        style === DEFAULT_COMPANY_STYLE ? null : (
          <SettingResetButton
            ariaLabel={gt("Reset company style to default")}
            onClick={() => setCompanyStyle(DEFAULT_COMPANY_STYLE)}
          />
        )
      }
      control={
        <div className="w-full sm:w-40">
          <Select
            value={style}
            onValueChange={(value) => {
              if (value !== null) setCompanyStyle(value);
            }}
          >
            <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt("Company style")}>
              <SelectValue>{styleLabel(style)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {COMPANY_STYLES.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.id === DEFAULT_COMPANY_STYLE
                    ? gt("{style} (default)", { style: styleLabel(option.id) })
                    : styleLabel(option.id)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}
