// What changed, newest first. List only what people can already use: the live
// website, a published server release, or the app build in early access.

export type ChangeArea = "App" | "Website" | "Server";

export type ChangelogMonth = {
  /** YYYY-MM */
  month: string;
  areas: { area: ChangeArea; changes: string[] }[];
};

export const CHANGELOG: ChangelogMonth[] = [
  {
    month: "2026-12",
    areas: [
      {
        area: "App",
        changes: [
          "1.1.0: record runs, walks, hikes and rides with GPS, with a live map, auto-pause and heart rate straps.",
          "1.1.0: make a running loop of the distance you want, with a voice guide.",
          "1.1.0: a redesigned Home that puts your plan, recovery and training load together.",
          "1.1.0: a redesigned Nutrition page that shows more of your day, with a week strip at the top.",
          "1.1.0: warm-up sets, strength programs that set your next weights, a shorter workout when time is tight, and your workout on the Lock Screen.",
          "1.1.0: vitamins, Finish my day, and logging food without a connection.",
          "1.1.0: a race countdown, race week, a medal wall, and triathlon and powerlifting events.",
          "1.1.0: mileage for shoes and bikes, widgets, a weekly review and larger text sizes.",
          "1.1.0: move your account to another server.",
          "Connect Garmin directly, and send planned workouts to your Garmin calendar.",
          "Clubs and club challenges, including with people on other Saker servers.",
          "Year in Review.",
          "Rep ranges in routines, a cleaner workout page and a slider for effort (RPE).",
          "Add several photos to one post, and share your workout as an image.",
          "Past races from 2022 on, in all 50 states, for your Event Passport.",
          "A redesigned profile, a badge collection and color food icons.",
          "Weather can use your approximate location.",
          "Use Saker with your own server.",
          "New accounts share with approved followers only. Lift numbers, body weight and food stay private.",
        ],
      },
      {
        area: "Website",
        changes: [
          "Log food and your weight on the web.",
          "Import from Cronometer, MyFitnessPal and FitNotes.",
          "Import your Strava history.",
          "Eight more starter plans in the Builder, which now works on a phone.",
          "Try the Builder without an account and send your plan to your phone after you sign up.",
          "Rep ranges in the Builder.",
        ],
      },
      {
        area: "Server",
        changes: [
          "0.10.2: try a server with no domain or account, keep one at a free fixed address with Tailscale Funnel, and let an AI agent do the setup.",
          "0.10.1: clubs work across servers.",
          "0.10.0: the first public release of the Saker Community Server.",
        ],
      },
    ],
  },
];
