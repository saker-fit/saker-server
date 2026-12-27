// The help center. Text uses two marks, read by components/help/RichText.tsx:
// **bold** for something on screen, and [words](/help) for a link.
// Describe only what the released app does, with the names it shows.

export type HelpBlock =
  | { type: "text"; text: string }
  | { type: "steps"; items: string[] }
  | { type: "list"; items: string[] };

export type HelpSection = { heading?: string; blocks: HelpBlock[] };

export type HelpArticle = {
  slug: string;
  category: HelpCategory;
  title: string;
  /** One sentence, shown in lists and to search engines. */
  summary: string;
  /** Other words people search for. */
  keywords: string;
  sections: HelpSection[];
};

export const HELP_CATEGORIES = ["Getting started", "Training", "Food and weight", "Privacy and account", "AI and Saker Pro"] as const;
export type HelpCategory = (typeof HELP_CATEGORIES)[number];

const text = (value: string): HelpBlock => ({ type: "text", text: value });
const steps = (...items: string[]): HelpBlock => ({ type: "steps", items });
const list = (...items: string[]): HelpBlock => ({ type: "list", items });

export const HELP_ARTICLES: HelpArticle[] = [
  {
    slug: "getting-started",
    category: "Getting started",
    title: "Set up Saker",
    summary: "Create a free account, set your units and goal, and connect your phone's health data.",
    keywords: "sign up signup create account install first steps units kilograms pounds miles onboarding",
    sections: [
      {
        blocks: [
          steps(
            "[Get the app](/get-app), or [create your account on the web](/login?mode=create) first. It is the same account in both places.",
            "Confirm your email with the code we send you.",
            "Answer the setup questions. Each answer is saved as you go, so you can stop and come back.",
            "Choose pounds or kilograms, and miles or kilometers, under **Settings > Units**.",
            "Under **Settings > Health Connections**, tap **Connect** to bring in workouts, steps, sleep and weight from Apple Health or Health Connect.",
          ),
          text("You need to be 13 or older. Saker is available in the United States for now."),
        ],
      },
      {
        heading: "What to do next",
        blocks: [
          list(
            "[Bring your history](/help/import-history) from Hevy, Strong, FitNotes, MacroFactor, Cronometer, MyFitnessPal or Strava.",
            "[Log a workout](/help/log-a-workout) or [log a meal](/help/log-food).",
            "[Build a plan on the web](/help/build-a-plan) and send it to your phone.",
          ),
        ],
      },
    ],
  },
  {
    slug: "import-history",
    category: "Getting started",
    title: "Bring your history from another app",
    summary: "Move workouts, weight and food from Hevy, MyFitnessPal, Strava and other apps into Saker.",
    keywords: "import migrate switch transfer csv export hevy strong fitnotes macrofactor cronometer myfitnesspal mfp strava fit file garmin",
    sections: [
      {
        blocks: [
          text("Imports run on the website, so they are easiest on a computer. You need a file exported from your old app."),
          steps(
            "Export your data from the app you are leaving. Each import page shows where to find it.",
            "Open the page for that app: [Hevy](/migrate/hevy), [Strong](/migrate/strong), [FitNotes](/migrate/fitnotes), [MacroFactor](/migrate/macrofactor), [Cronometer](/migrate/cronometer) or [MyFitnessPal](/migrate/myfitnesspal). MyFitnessPal only offers the export to its Premium members.",
            "Choose the file, check the preview, and confirm.",
            "Open the app. Your history appears after it syncs.",
          ),
          text("For Strava, and for single FIT files from a watch, sign in and open [Import & export](/imports)."),
        ],
      },
      {
        heading: "If something looks wrong",
        blocks: [
          text("Exercises are matched to Saker's own library by name, so look over the preview before you confirm. If an import stops or looks wrong, write to [support](/support) and say which app the file came from. Please don't email the file itself unless we ask for it."),
        ],
      },
    ],
  },
  {
    slug: "health-and-watches",
    category: "Getting started",
    title: "Connect Apple Health, Health Connect or Garmin",
    summary: "Bring in workouts, heart rate, sleep and weight from your phone and watch.",
    keywords: "sync apple watch garmin fitbit oura samsung wearable steps sleep heart rate missing activity",
    sections: [
      {
        heading: "Apple Health and Health Connect",
        blocks: [
          steps(
            "Open **Settings > Health Connections**.",
            "Tap **Connect** and allow the kinds of data you want Saker to read.",
            "Record on your watch as usual. New activities show up in Saker after your watch has synced with your phone.",
          ),
          text("Any watch or ring that writes to Apple Health or Health Connect works this way. Saker writes back only the weight and meals you log in Saker and, if you turn it on, the activities you record."),
        ],
      },
      {
        heading: "Garmin",
        blocks: [
          text("Garmin has its own section in **Health Connections**. Connecting it brings in activities straight from Garmin Connect. Garmin data is never sent to other Saker servers, to an AI you connect, or to an AI you use with your own key. Saker Pro's built-in AI gets it only if you allow **Device health**. The Garmin connection works on Saker Cloud, not on a server you run yourself."),
        ],
      },
      {
        heading: "An activity is missing",
        blocks: [
          list(
            "Check that the watch's own app shows it. If it doesn't, the watch hasn't synced yet.",
            "On iPhone, open the Health app, tap your picture, then **Apps**, and check that Saker may read workouts.",
            "On Android, open Health Connect and check that both your watch's app and Saker have permission.",
          ),
        ],
      },
    ],
  },
  {
    slug: "log-a-workout",
    category: "Training",
    title: "Log a workout",
    summary: "Log lifts set by set, or add a run, ride or other cardio by hand.",
    keywords: "lifting strength sets reps rpe rest timer routine cardio run manual gps record",
    sections: [
      {
        heading: "Lifting",
        blocks: [
          steps(
            "Tap **+** and choose **Log Lift**.",
            "Start one of your routines or an empty workout, and add exercises as you go.",
            "Enter the weight and reps and check off each set. A rest timer runs between sets.",
            "Finish the workout to save it.",
          ),
        ],
      },
      {
        heading: "Running, riding and other cardio",
        blocks: [
          text("In the newest version of the app, tap **+** and choose **Record run** to record a run, walk, hike or ride with your phone's GPS. If you use a watch, record with it or its app and [connect it](/help/health-and-watches). To add something by hand, tap **+** and choose **Log Cardio**."),
          text("To see how far a pair of shoes or a bike has gone, open your profile and choose **Shoes and bikes** under **Training**. Saker adds your runs and rides to it by itself."),
        ],
      },
      {
        heading: "Work out your numbers",
        blocks: [
          text("The [one-rep max calculator](/calculators/one-rep-max) and the [plate calculator](/calculators/plates) are free on the web and need no account."),
        ],
      },
    ],
  },
  {
    slug: "build-a-plan",
    category: "Training",
    title: "Build a training plan on the web",
    summary: "Lay out weeks of lifting and running in the Builder, then send the plan to your phone.",
    keywords: "builder program template plan send to device phone schedule weeks 5k 10k half marathon beginner strength",
    sections: [
      {
        blocks: [
          steps(
            "Open the [Builder](/builder). You can try it without an account.",
            "Start from one of the 11 starter plans, or from an empty week.",
            "Add and move sessions. The week summary shows the load as you go.",
            "Choose **Send to Device**. If you aren't signed in, you can create a free account there and keep your draft.",
            "Open the app. The plan is in your planner.",
          ),
          text("To change a plan later, load it back from your account in the Builder and send it again."),
        ],
      },
    ],
  },
  {
    slug: "event-passport",
    category: "Training",
    title: "Keep your races in the Event Passport",
    summary: "Find a race or meet you did, add your result and collect its medal.",
    keywords: "race medal marathon 5k result finish time passport find races add race event triathlon ironman hyrox powerlifting meet",
    sections: [
      {
        blocks: [
          steps(
            "Open your profile and go to the Event Passport.",
            "Choose **Find races** and look for the race by name, state or date.",
            "Pick your distance and add your time. If you link the activity from your watch, the time and distance are filled in.",
            "Your race and its medal appear under **My medals**.",
          ),
          text("Besides runs, the Passport has triathlons, HYROX races and powerlifting meets. If yours isn't listed, add it yourself and choose whether only you see it or everyone can find it."),
        ],
      },
      {
        heading: "Planning a race",
        blocks: [
          text("The [race time predictor](/calculators/race-time) turns a recent result into a goal time."),
        ],
      },
    ],
  },
  {
    slug: "log-food",
    category: "Food and weight",
    title: "Log food",
    summary: "Search, scan a barcode, or copy a meal you have logged before.",
    keywords: "calories macros barcode scan recipe meal copy yesterday quick add protein search food",
    sections: [
      {
        blocks: [
          steps(
            "Tap **+** and choose **Log Food**, or open the **Food** tab.",
            "Search for the food, or scan the barcode on the package.",
            "Choose the serving and amount, then add it.",
          ),
        ],
      },
      {
        heading: "Faster ways",
        blocks: [
          list(
            "**Quick Log** adds calories and macros without picking a food.",
            "**Library** holds the foods and recipes you have saved.",
            "You can copy a meal, or a whole day, to another day.",
          ),
          text("Barcode scanning and food search are free, with no daily limit."),
        ],
      },
      {
        heading: "On the web",
        blocks: [
          text("Sign in and open [Food](/food) to search, quick add or copy a day, and [Body](/body) to log your weight. It is the same log as in the app. Barcode scanning needs the app."),
        ],
      },
    ],
  },
  {
    slug: "calorie-target",
    category: "Food and weight",
    title: "How your calorie target works",
    summary: "Saker starts from an estimate, then adjusts it to your own weight trend and food log.",
    keywords: "tdee expenditure maintenance deficit surplus weekly check-in adaptive macro goal lose gain weight strategy targets",
    sections: [
      {
        blocks: [
          text("Your first target comes from a formula that uses your height, weight, age, sex and activity. It is the same kind of estimate as our [calorie calculator](/calculators/calories). A formula can easily be a few hundred calories off for one person."),
          text("After that, Saker compares what you ate with how your weight moved. If you lose faster than your food log predicts, you burn more than the formula thought, and your target goes up. If you lose slower, it goes down."),
        ],
      },
      {
        heading: "The weekly check-in",
        blocks: [
          text("Open the **Food** tab and switch to **Targets** to see your estimated burn, your plan for the week and your check-in. You see each suggested change and can accept it or keep last week's numbers."),
          list(
            "Weigh yourself a few mornings a week. One reading says little, because water moves your weight from day to day.",
            "Log whole days. A day with only breakfast in it looks like a day of very little food.",
          ),
        ],
      },
      {
        heading: "Before you rely on it",
        blocks: [
          text("Saker is not medical advice. Talk to a doctor or dietitian first if you are pregnant, under 18, have a medical condition, or have had an eating disorder."),
        ],
      },
    ],
  },
  {
    slug: "privacy-settings",
    category: "Privacy and account",
    title: "Choose who sees your activity",
    summary: "What followers can see by default, and how to change it.",
    keywords: "private public followers share hide block mute profile visibility heart rate weight",
    sections: [
      {
        heading: "New accounts",
        blocks: [
          text("Followers you approve can see your workouts, routines, activity details with heart rate, and your Event Passport. Your lift numbers, body weight, food, sleep and body measurements stay private."),
        ],
      },
      {
        heading: "Change it",
        blocks: [
          text("Open **Settings > Privacy**."),
          list(
            "**Content Visibility** sets who sees your workouts, routines, food and sleep, and who can compare stats with you, all at once.",
            "**Passport Visibility** sets who sees your races.",
            "**Sharing & search** covers activity details, heart rate, lift numbers, body weight, and whether people can find you by your handle.",
            "Muted and blocked accounts are listed there too.",
          ),
          text("The [privacy policy](/privacy-policy) says what we store and why."),
        ],
      },
    ],
  },
  {
    slug: "account-and-data",
    category: "Privacy and account",
    title: "Your password, your data and deleting your account",
    summary: "Reset a password, download everything you have logged, or delete your account.",
    keywords: "forgot password reset code change email export download delete account gdpr data",
    sections: [
      {
        heading: "Reset or change your password",
        blocks: [
          text("On the sign-in screen, tap **Forgot password?**. We email you a 6-digit code. If you are signed in, use **Settings > Account > Change Password**."),
        ],
      },
      {
        heading: "Download your data",
        blocks: [
          text("Sign in on the web, open [Import & export](/imports), and choose **Download everything**. You get one ZIP file with your workouts, food, weight, plans, clubs and more, and your photos. The page lists the few things that aren't in it."),
        ],
      },
      {
        heading: "Delete your account",
        blocks: [
          text("In the app, use **Settings > Account > Delete Account**. You can also [do it on the web](/account-deletion). This erases your data and can't be undone, so download it first. If you pay for Saker Pro, [cancel it in the store](/help/saker-pro) as well."),
        ],
      },
    ],
  },
  {
    slug: "own-server",
    category: "Privacy and account",
    title: "Use Saker with your own server",
    summary: "Connect the app to a Saker server that you or someone you trust runs.",
    keywords: "self host self-hosted community server docker address switch cloud",
    sections: [
      {
        blocks: [
          text("Most people use Saker Cloud and can skip this. If you want your data on your own computer, [set up a server](/self-host) first."),
          steps(
            "On the app's sign-in screen, tap **Use my own server**.",
            "Enter the server's address and tap **Check server**.",
            "Check the name, then tap **Use this server**.",
            "Close Saker completely and open it again.",
            "Tap **Sign Up**. The account exists only on that server. If it asks for an invite code, get one from the person who runs the server.",
          ),
          text("To go back, tap **Server: ... · Change** on the sign-in screen, then **Switch back to Saker Cloud**. To take your data with you, use **Settings > Move to another server**. A server you run needs version 0.11 or newer for this, and Garmin data stays behind."),
          text("Whoever runs a server can read everything stored on it. Only join one run by someone you trust."),
        ],
      },
    ],
  },
  {
    slug: "ai-options",
    category: "AI and Saker Pro",
    title: "Choose an AI assistant, or none",
    summary: "Saker works fully without AI. If you want it, there are four ways to get it.",
    keywords: "chatgpt claude gemini api key assistant coach on-device basic ai turn off",
    sections: [
      {
        blocks: [
          text("Open **Settings > AI assistant** and pick one."),
          list(
            "**No AI** turns AI off.",
            "**On this phone** is Basic AI: free, and it runs on the phone itself. It needs a recent phone.",
            "**My ChatGPT or Claude account** lets your own ChatGPT or Claude read your Saker data and suggest changes. See [Connect AI](/start#connect-ai).",
            "**Saker Pro** includes an assistant with nothing to set up. See [Saker Pro](/help/saker-pro).",
            "**My API key** uses your own key from OpenAI, Anthropic or Google Gemini. You pay them directly.",
          ),
          text("The assistant suggests changes to your plan or log. Nothing changes until you approve it. AI can be wrong, so check what it says, above all about injuries and food."),
        ],
      },
    ],
  },
  {
    slug: "saker-pro",
    category: "AI and Saker Pro",
    title: "Saker Pro: what it adds and how to cancel",
    summary: "Logging and tracking are free. Pro adds built-in AI and a few extras.",
    keywords: "subscription cancel billing refund price restore purchase pro paid free",
    sections: [
      {
        blocks: [
          text("Logging, history, food tracking, plans, imports and races are free, with no caps. Saker Pro adds the built-in AI assistant and extras such as themes, app icons, medal frames and timer sounds."),
          text("You can buy it only in the app. The store shows the price before you pay."),
        ],
      },
      {
        heading: "Cancel",
        blocks: [
          list(
            "**iPhone:** open the **Settings** app, tap your name, then **Subscriptions**, then Saker.",
            "**Android:** open Google Play, tap your picture, then **Payments & subscriptions**, then **Subscriptions**, then Saker.",
          ),
          text("You keep Pro until the end of the time you paid for. Your logs and history stay. Deleting your account doesn't cancel the subscription, so cancel it in the store too."),
        ],
      },
      {
        heading: "Refunds",
        blocks: [text("Apple and Google handle refunds. The [refund policy](/refund-policy) has the links.")],
      },
    ],
  },
];

export function helpPath(slug: string) {
  return `/help/${slug}`;
}

export function findHelpArticle(slug: string): HelpArticle | null {
  return HELP_ARTICLES.find((article) => article.slug === slug) ?? null;
}

/** An article's words without the marks, for search. */
export function helpPlainText(article: HelpArticle): string {
  const body = article.sections.flatMap((section) => [
    section.heading ?? "",
    ...section.blocks.flatMap((block) => (block.type === "text" ? [block.text] : block.items)),
  ]);
  return [article.title, article.summary, article.keywords, ...body]
    .join(" ")
    .replace(/\*\*/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}
