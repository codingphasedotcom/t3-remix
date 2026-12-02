import {
  COMPANY_STYLES,
  DEFAULT_COMPANY_STYLE,
  setCompanyStyle,
  useCompanyStyle,
} from "../board/companyStyle";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

export function CompanyStyleRow() {
  const style = useCompanyStyle();
  return (
    <SettingsRow
      {...searchableSetting("company-style")}
      description="How companies look: the board, dashboard, org chart, and their dialogs. Glass is frosted panels with bright color; Cartoon is outlined stickers. Both follow light and dark mode."
      resetAction={
        style === DEFAULT_COMPANY_STYLE ? null : (
          <SettingResetButton
            label="company style"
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
            <SelectTrigger size="sm" className="w-full min-w-0" aria-label="Company style">
              <SelectValue>
                {COMPANY_STYLES.find((option) => option.id === style)?.label}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {COMPANY_STYLES.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.id === DEFAULT_COMPANY_STYLE ? `${option.label} (default)` : option.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}
