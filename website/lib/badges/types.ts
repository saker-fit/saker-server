export type BadgeVariant = "official_dark" | "external_dark";
export type BadgePersonalizationMode = "template" | "filled";

export type BadgeLabelMode =
  | "official"
  | "event_record"
  | "verified_result";

export interface EventBadgeInput {
  variant: BadgeVariant;
  eventName: string;
  subtitle?: string;
  dateLabel?: string;
  personalizationMode?: BadgePersonalizationMode;
  athleteName?: string;
  resultLabel?: string;
  resultTypeLabel?: string;
  accentColor?: string;
  borderColor?: string;
  labelMode?: BadgeLabelMode;
  verified?: boolean;
  footerDisclaimer?: string | null;
  stateCode?: string | null;
  stateOutlineSvg?: string | null;
  discipline?: string | null;
  showDisclaimer?: boolean;
}

export interface StoredEventBadgeConfig {
  variant?: BadgeVariant;
  label_mode?: BadgeLabelMode | null;
  subtitle?: string | null;
  date_label?: string | null;
  athlete_name?: string | null;
  result_label?: string | null;
  result_type_label?: string | null;
  accent_color?: string | null;
  border_color?: string | null;
  footer_disclaimer?: string | null;
  verified?: boolean;
  state_code?: string | null;
  state_outline_svg?: string | null;
  discipline?: string | null;
  show_disclaimer?: boolean;
  has_state_outline?: boolean;
}
