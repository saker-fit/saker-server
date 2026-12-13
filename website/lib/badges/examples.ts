import type { EventBadgeInput } from "./types.ts";

export const officialBadgeExample: EventBadgeInput = {
  variant: "official_dark",
  eventName: "HYROX",
  subtitle: "WASHINGTON_DC",
  dateLabel: "3.7.26",
  personalizationMode: "template",
  stateCode: "DC",
  labelMode: "official",
  discipline: "hyrox",
  showDisclaimer: false,
};

export const externalBadgeExampleWithDisclaimer: EventBadgeInput = {
  variant: "external_dark",
  eventName: "ROCK 'N' ROLL ARIZONA MARATHON",
  subtitle: "Tempe, AZ",
  dateLabel: "Jan 19, 2025",
  personalizationMode: "template",
  verified: false,
  stateCode: "AZ",
  labelMode: "event_record",
  discipline: "run",
  footerDisclaimer:
    "Independent event record in Saker. Not affiliated with or endorsed by the event organizer.",
  showDisclaimer: true,
};

export const externalBadgeExampleInApp: EventBadgeInput = {
  ...externalBadgeExampleWithDisclaimer,
  showDisclaimer: false,
};
