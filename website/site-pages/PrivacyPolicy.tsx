import React from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

const LAST_UPDATED = 'December 27, 2026';

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-4">
    <h2 className="text-xl font-bold text-white uppercase tracking-wide">{title}</h2>
    {children}
  </section>
);

const List: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ul className="list-disc list-inside space-y-2 ml-4">{children}</ul>
);

const PrivacyPolicy: React.FC = () => {
  return (
    <div className="min-h-screen bg-background-dark text-white">
      <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm text-slate-400 hover:text-primary transition-colors mb-8"
        >
          <ArrowLeft size={16} />
          Back to Home
        </Link>

        <h1 className="font-headline text-4xl font-bold uppercase tracking-tight text-white mb-8">
          Privacy Policy
        </h1>

        <div className="prose prose-invert prose-slate max-w-none space-y-6 text-slate-300">
          <p className="text-sm text-slate-500 font-mono">
            Last Updated: {LAST_UPDATED}
          </p>

          <Section title="Who We Are">
            <p>
              Saker (&quot;Saker,&quot; &quot;we,&quot; &quot;us&quot;) is a fitness app for iOS and Android, together with
              the saker.fit website and web builder. It is operated by Saker LLC, a company in the United
              States. This policy covers the apps, saker.fit and the
              cloud services behind them.
            </p>
            <p>
              Contact for privacy questions and requests:{' '}
              <a href="mailto:support@saker.fit" className="text-primary hover:underline">support@saker.fit</a>.
            </p>
          </Section>

          <Section title="Summary">
            <List>
              <li>You need an account to use Saker: an email address and password or, on iPhone where the app offers it, Sign in with Apple.</li>
              <li>Your training, nutrition, weight and health data is stored in your Saker account so it syncs across your devices and the website.</li>
              <li>Connecting Apple Health or Health Connect is optional. We use that data only to provide Saker&apos;s features. We never use it for advertising, never sell it, and never share it with data brokers.</li>
              <li>Saker has no ads and no analytics service of its own. The app sends crash reports to Sentry with personal details removed, and you can turn them off. Google ML Kit sends diagnostics when you scan barcodes or read labels. Both are described below.</li>
              <li>Saker Pro is an optional subscription you can buy in the iPhone app through the App Store, and in the Android app through Google Play once Saker is there. Apple or Google takes the payment; Saker never receives your card or bank details.</li>
              <li>If you use Saker Pro&apos;s built-in AI, Saker sends what each request needs to Anthropic, which runs the Claude models. Saker keeps only usage counts, never your messages, the replies or your photos.</li>
              <li>Basic AI, on phones that have their own AI model, runs that model on your phone. Saker does not send your data to an AI company for it.</li>
              <li>The optional cycle log in the app stays on your phone. Saker never receives it. See Private Cycle Log below.</li>
              <li>Connecting Garmin is optional. Garmin data is used only for your own training in Saker, is never sold, never sent to other Saker servers and never used to train AI. See Garmin Connect below.</li>
              <li>You can delete your account and its data at any time.</li>
            </List>
          </Section>

          <Section title="What We Collect and Why">
            <p>
              <strong className="text-white">Account.</strong> Your email address and password, used to create your
              account, sign you in, and send account emails such as confirmation and password reset. Passwords are
              stored hashed by our authentication provider; we cannot read them.
            </p>
            <p>
              <strong className="text-white">Sign in with Apple (iPhone, where offered).</strong> If you use it instead of a password,
              Apple gives Saker an identifier for your Apple account, your name if you share it, and your email address, or a
              private relay address if you choose to hide yours. Saker never sees your Apple password. When you delete your account,
              Saker also asks Apple to end its access.
            </p>
            <p>
              <strong className="text-white">Profile.</strong> Your username, and optionally a display name, profile
              photo, bio, date of birth, sex, height, activity level, maximum heart rate, location (a city or zip code
              you type), timezone, units, and free-text notes about your goals, injuries or limitations, schedule and
              equipment. We use these to personalise training plans and to estimate calories and energy
              expenditure. Your username, display name, photo and bio are visible to other Saker users who find or
              follow you, subject to your privacy settings. Profiles are private by default: people must ask to follow
              you, and you approve each request, unless you make your profile public. Signed-in Saker users
              can find your account by its exact @handle; it appears in partial-name searches only if your profile
              is public or you turn on friend search by handle.
            </p>
            <p>
              <strong className="text-white">Who sees your activity.</strong> When you set up the app you choose
              Private, Followers or Public; Followers is preselected. With Followers, people you approved as
              followers see your workouts, routines, activity details (such as distance, pace and heart rate,
              including heart-rate zones) and Event Passport. Your lift numbers, bodyweight, nutrition, sleep and
              body measurements stay private unless you choose to share them. You can change any of this at any time
              in Settings &gt; Privacy, in the app or on saker.fit.
            </p>
            <p>
              <strong className="text-white">Training, nutrition and body data you enter.</strong> Workouts,
              exercises, sets, routines, programs, planned workouts, recovery sessions, weight entries and goals,
              water intake, food logs, custom foods, recipes, nutrition goals and check-ins, fasting sessions,
              equipment, cardio sessions you enter by hand, body measurements (such as waist or body-fat
              percentage), your shoes and bikes with their distance, and race or event results. This is the core of Saker. Body measurements are private to
              you: they are never shown to other people, shared with other servers, or put in a feed.
              If you delete an activity that came from Apple Health or Health Connect, Saker keeps a short record
              of it (its source and source ID, type, name, date, duration and distance) so the next sync does not
              bring it back; you can see and restore these under Deleted activities. Reminders you turn on are
              scheduled on your device; their settings are not sent to Saker.
            </p>
            <p>
              <strong className="text-white">Apple Health and Health Connect (optional).</strong> If you connect them
              and grant permission, Saker reads steps, heart rate, resting heart rate, heart-rate variability, sleep,
              workouts from other apps and devices, distance, active and total calories burned, weight, and
              nutrition, including history older than 30 days on Android if you allow it. We store daily summaries,
              imported workouts, weight and meals in your Saker account so they appear on your dashboard and in your
              history. Saker writes back only weight entries and nutrition logs that you create in Saker and, if you
              turn it on, activities you record with your phone in Saker, with their route, distance, estimated calories
              and strap heart rate. We never delete or change other data in Apple Health or Health Connect.
            </p>
            <p>
              <strong className="text-white">Workout routes from Apple Health (optional).</strong> On iPhone, if you
              also allow workout routes, Saker reads the GPS route, pace, elevation and laps recorded with your
              workouts from the past year, and with older ones when you open them, and stores them in your Saker
              account to show you maps, splits and best efforts. Heart-rate readings are not part of this; they stay on your phone. Only you can see the full
              route. When you share an activity with a route, Saker adds a route map to the post if your sharing
              settings let the people who can see the post see your activities. It leaves out the start and end of
              the route unless you switch that off, and you can remove the map before you share. The map picture is
              part of the post, so it goes wherever the post goes, including to followers on other Saker servers.
              Deleting the activity or your account deletes the stored route. You can turn route access off in the
              Health app at any time; routes already stored stay until you delete the activity.
            </p>
            <p>
              <strong className="text-white">Imports on saker.fit (optional).</strong> If you upload an export file
              from Hevy, Strong, FitNotes, Cronometer or MyFitnessPal (CSV) or MacroFactor (XLSX), Strava&apos;s bulk
              export (ZIP or activities.csv), or an activity file (FIT) from your watch or bike computer, on saker.fit,
              we read that file and save its workouts, activities, weigh-ins or nutrition logs to your account. A Strava export is read in your browser, and
              only activity summaries are sent to Saker (name, type, time, distance, heart rate, calories, elevation,
              gear name and the original file name). Saker does not connect to those services or read anything
              else from them.
            </p>
            <p>
              <strong className="text-white">Posts and social activity (optional).</strong> Posts, captions, photos,
              comments, likes, follows, blocks, and reports you submit. Posts are visible according to the visibility
              you choose. If your profile is public, posts you mark public can appear in Discover to any signed-in
              Saker user, not only your followers. Activity posts can include workout details such as heart-rate
              zones; Saker creates a daily recap post only if you turn that on.
            </p>
            <p>
              <strong className="text-white">Photos.</strong> Profile photos and post photos you choose. On iOS and
              Android we re-encode photos and remove their embedded metadata (such as GPS location) before upload.
              Profile photos are shown only to people allowed to see your profile. Post photos are shown only to
              people allowed to see the post. Progress photos you add to your private gallery are stored in
              private storage that only your account can read; they are never shown to other people, shared with
              other servers, or put in a feed, and they are deleted with your account.
            </p>
            <p>
              <strong className="text-white">Push notifications (optional).</strong> Push notifications are off until
              you turn them on in the app (Settings &gt; Push notifications) and allow them on your phone. When you
              do, Saker stores your phone&apos;s push token, the platform, the app build, and which kinds of
              notification you want (comments, likes, new followers, follow requests and approvals). Each push
              contains the same short text as the matching notification in the app, for example who liked or
              commented. Turning push off or signing out deletes the phone&apos;s push token from Saker; a token
              that stops working is disabled and deleted after 90 days. Saker does not send marketing or
              advertising pushes.
            </p>
            <p>
              <strong className="text-white">Monthly challenges and clubs (optional).</strong> If you join a monthly
              challenge, Saker stores which challenge you joined and whether you show your progress to followers;
              your progress is worked out from your own workouts and logs and shown only to followers you accepted
              who also joined, if your sharing settings already let them see that activity. If you create or join a
              club, Saker stores the club&apos;s name, description and settings, your membership and role, club posts
              you write, and whether you count your activity in the club. Club members see each other&apos;s names,
              usernames, photos, roles and posts; your progress appears on club leaderboards and in club expeditions only if you turn on
              counting your activity. Club owners and moderators see join requests, invites, bans and the
              club&apos;s moderation log, and can remove posts. You can report clubs and club posts.
            </p>
            <p>
              <strong className="text-white">Plan helper (optional).</strong> You can invite one person, such as a friend or coach, to
              help with your training plan. If they accept, they see your planned sessions for the next four weeks (names,
              days, notes, exercises and targets), not what you did, your weight, food or health data. They can suggest
              changes, and nothing changes until you approve it. Either of you can stop at any time, which deletes the
              suggestions between you.
            </p>
            <p>
              <strong className="text-white">Camera.</strong> The camera is used to scan barcodes, read nutrition
              labels, and take food photos. Barcode scanning and label reading happen on your device, and only the
              barcode number leaves it. If you log food with the AI assistant in the app, the food, nutrition-label
              or cookbook photos you choose go from your device directly to the AI provider you picked, only after
              you allow Food photos, and with embedded metadata such as GPS location removed. Saker never receives
              them. See AI Assistant in the App below. With Saker Pro&apos;s built-in AI, a food photo
              you choose goes through Saker to Anthropic instead, as described under Saker Pro&apos;s Built-In AI
              below.
            </p>
            <p>
              <strong className="text-white">Food database contributions.</strong> If you add a food to Saker&apos;s
              shared food database or report wrong food data, we store that contribution or report with your account
              ID so the database stays accurate for everyone.
            </p>
            <p>
              <strong className="text-white">Technical data.</strong> When your device or browser connects to our
              servers, our hosting providers record technical information such as IP address, device and app or
              browser type, and the time of the request, for security and troubleshooting.
            </p>
            <p>
              <strong className="text-white">Microphone.</strong> If you dictate a food description, the app uses the
              microphone only while you dictate. The audio goes to your phone&apos;s own speech recognizer (from Google
              or Apple), which runs on your device when it can; before the app uses that recognizer&apos;s online
              service, it tells you. Saker never receives or stores the audio. Only the text you review is used.
            </p>
            <p>
              <strong className="text-white">Location.</strong> Saker reads your device&apos;s location only when you
              ask for it, in the cases below, and never sends your position during a run to anyone. First, it reads
              your approximate location if you tap &ldquo;Use my location&rdquo; when setting the location for weather:
              only then does the app ask for location permission (approximate only on Android; on iPhone, Precise is
              off unless you turn it on). Your phone rounds that position to about 1 km and sends it to OpenStreetMap
              Nominatim to find your city; Saker saves only the city and state as your profile location, never the
              coordinates. You can always type a city instead.
            </p>
            <p>
              <strong className="text-white">Running loops.</strong> Second, if you tap &ldquo;Use my location&rdquo;
              when choosing where a running loop or route starts, the app asks for your exact location, reads it once and uses it
              only to move the map on your phone. If you search for an address or place instead, your device sends the
              text you typed to the U.S. Census Bureau&apos;s address lookup or to OpenStreetMap Nominatim to find it, without
              your account. Loops are made on your
              phone: where you start, where you go, the loops and routes you save and the runs they avoid stay there and are not sent to Saker, unless you
              send a loop or route to your Garmin account (see Garmin Connect below). Your phone downloads street data for map
              squares about 5 km wide from Saker, without your account.
            </p>
            <p>
              <strong className="text-white">Live run guide.</strong> Third, if you start the guide for a running loop or a route to a place,
              Saker asks for your exact location and reads it until the run ends or you stop the guide, also while the
              screen is off or another app is open, so it can tell you about turns. On Android a notification shows the
              whole time; on iPhone the system&apos;s location sign does. The guide never reads your location when it is
              not on. Your positions are used on your phone and are not saved or sent to Saker or anyone else, unless you also
              turn on &ldquo;Record this run on my phone&rdquo; (see below). The phone&apos;s
              own voice or an optional downloaded voice says the directions. After the run your phone remembers which streets you ran, so
              later loops can go elsewhere; you can forget them on the screen shown at the end.
            </p>
            <p>
              <strong className="text-white">Recording a run.</strong> Fourth, if you record a run, walk, hike or ride, Saker
              asks for your exact location and reads it from Start until you tap Finish, also while the screen is off or
              another app is open, to measure your route, distance, pace and climb. On Android a notification shows the
              whole time; on iPhone the system&apos;s location sign does. During the activity the recording stays on your
              phone. When you save it, the route with its times, speed and elevation goes to your Saker account, where
              only you can see it unless you share it; if you discard it, it is deleted from your phone. A recording you
              have not saved yet, or that could not be sent yet, stays on your phone, also after you sign out, until you
              save or discard it or delete your account in the app. Deleting the activity or your account deletes the
              stored route. When you share it, the same choices apply as for other routes: Saker hides the start and the
              end of the route unless you switch that off, and you can leave the map out. If you connect a Bluetooth
              heart rate strap, Saker reads your heart rate from it while you record, and saves it with the activity in
              your account. Saker looks for nearby Bluetooth devices only while you choose a strap or while it connects to
              the one you chose, and keeps nothing about other devices. Others see heart rate on a post only if you share
              heart rate in your privacy settings. Calories are an estimate from the kind of activity, your speed and your
              weight. If you trim a saved activity, the part you cut off is deleted from your account; a post you already
              shared keeps its old map and numbers.
            </p>
            <p>
              <strong className="text-white">Downloaded voice for the run guide (optional).</strong> The run guide can use a
              computer-made voice. If you choose it, your phone downloads the voice files once from Saker&apos;s servers
              on Cloudflare. The request names only the files, not your account, your location or your run; like any
              download, it shows Cloudflare your IP address. The directions are turned into speech on your phone and are
              not sent to us or kept.
            </p>
            <p>
              <strong className="text-white">Places Saker knows.</strong> The only places Saker knows are the ones you type or choose this way: the
              location in your profile (a city or zip code), used for weather; and the place of an event in your
              Event Passport, which is the event&apos;s listed location or a place you pick from a search, and can be
              as precise as a venue. When you search for a place, your device sends the search text to OpenStreetMap
              Nominatim, and Saker stores the chosen place&apos;s name and coordinates with your entry.
            </p>
            <p>
              <strong className="text-white">Events you add, and official results.</strong> When you add an event that
              Saker does not list, you choose whether only you see it or everyone in Saker can find it. A public event
              shows its name, date, place, kind and web page, and never who added it. If you look for your own result at a
              past powerlifting meet, Saker&apos;s server reads that meet&apos;s published results from OpenPowerlifting, a
              public database, and compares them with the name you type and the birth year in your profile; neither is
              sent to OpenPowerlifting. Saker keeps nothing about you from it unless you link a result. Then it stores the
              lifts of that result with your entry, and you can unlink it at any time.
            </p>
            <p>
              <strong className="text-white">Sign-in check.</strong> When you sign in, create an account, reset your
              password, change your email or delete your account, in the app or on saker.fit, Cloudflare Turnstile checks that a person,
              not an automated program, is making the request. Turnstile receives your IP address and technical
              information about your browser or device for that check, and tells us only whether it passed.
            </p>
            <p>
              Saker does not follow where you are. It reads your exact location only while something you started needs it,
              and the only exact routes it stores are those of workouts you import and of activities you record and save,
              as described on this page. We do not collect your contacts, audio recordings, browsing history, payment
              details or advertising identifier. Saker Pro payments are handled entirely by Apple or Google.
            </p>
          </Section>

          <Section title="Connect AI (Optional)">
            <p>
              On saker.fit you can connect an AI assistant, such as ChatGPT, to your Saker account. You choose the
              assistant and approve the connection. A connected assistant can read your profile, weight, nutrition,
              workouts, training plan, recovery and device health data (steps, sleep, heart rate and activities from
              Apple Health or Health Connect, but never Garmin data). It can propose changes to your weight, water
              and food logs, workouts, recovery sessions, planner and programs, which Saker applies only after you
              approve them. Proposals you don&apos;t approve expire and are deleted.
            </p>
            <p>
              What the assistant reads is sent to the company that runs it and is handled under that company&apos;s
              privacy policy, not this one. You can disconnect an assistant at any time on saker.fit/connect-ai; this
              stops further access but does not delete what the assistant already received.
            </p>
            <p>
              The AI connection uses its own sign-in, run by Auth0, separate from your Saker sign-in. Connection
              records, sign-in state and proposals awaiting your review are kept in Upstash Redis. A proposal&apos;s
              full contents there expire within 15 minutes, and sign-in state within 10 minutes. Saker keeps a
              short receipt of each change you approved, so a retry can&apos;t apply it twice, and a minimal
              identifier for each connection, so it can never be reassigned to another account. Deleting your Saker
              account ends its connections; your Auth0 sign-in and your assistant account are not deleted
              automatically.
            </p>
          </Section>

          <Section title="AI Assistant in the App (Optional, Your Own Key)">
            <p>
              The AI assistant in the Saker app is off until you set it up in{' '}
              <strong className="text-white">Settings &gt; AI assistant</strong>. It uses an AI provider and an
              API key that you choose and supply: Anthropic, OpenAI or Google Gemini. Your messages, and the Saker data
              the assistant reads to answer them, go from your device directly to that provider under your key, and
              are handled under that provider&apos;s terms and privacy policy, not this one. Saker never receives your
              key, your messages or the provider&apos;s replies. Only the assistant&apos;s requests to read or preview
              your Saker data pass through Saker, signed in as you. Nothing is sent to the provider unless you send a
              message or ask the assistant to do something.
            </p>
            <p>
              Before the first message, you choose which categories the assistant may read, for each provider:
              profile and training context (account ID, units, time zone, goals, active program, training preferences
              and injuries); weight; nutrition (food log, water, fasting and targets); workouts; training plan;
              recovery and sauna sessions; and device health (steps, sleep, heart rate and device-recorded
              activities). Device health includes data Saker imported from Health Connect or Apple Health, so if you
              allow it, that data is sent to the provider you chose. The assistant can propose changes, which Saker
              applies only after you approve them. You can change these categories at any time.
            </p>
            <p>
              If you log food with the assistant, the description you type or dictate (as text) is sent to the same
              provider after you allow Nutrition, and food photos only after you also allow Food photos. If you import
              a recipe from a web address, your device fetches the page and sends only its recipe text to the
              provider.
            </p>
            <p>
              Instead of a provider you can choose Home AI: an AI server that you run or pick yourself, at an address you
              enter. Your messages, and the data you allow, then go from your phone to that address, not to an AI company
              chosen by Saker. Whoever runs that server can see them. The address and its key are kept like an API key.
            </p>
            <p>
              Your API key is kept only on your device, in the Android Keystore or iOS Keychain, and is not included
              in device backups. Saved chats are kept only on your device, encrypted, for up to 90 days. You can delete
              them in the app at any time. Allowing fewer categories deletes the saved chats that could hold the
              ones you withdrew, and signing out or deleting your Saker account removes your keys and saved chats from
              the device. None of this deletes what the provider already received; manage that with the provider.
            </p>
          </Section>

          <Section title="Saker Assistant on saker.fit (Optional, Your Own Key)">
            <p>
              The assistant on saker.fit uses an AI provider and an API key that you choose and supply: Anthropic,
              OpenAI or Google Gemini. Your messages, and the Saker data the assistant reads to answer them, go from
              your browser directly to that provider under your key, and are handled under that provider&apos;s
              terms and privacy policy, not this one. Saker never receives or stores your key, your messages or
              the provider&apos;s replies. Only the assistant&apos;s requests to read or preview your Saker data pass
              through Saker.
            </p>
            <p>
              The assistant reads your Saker data only through Saker, while you are signed in, and only in the
              categories you leave switched on before you start: profile and goals (account ID, permissions, units,
              time zone, weight goal, nutrition targets and training preferences); training (logged workouts,
              routines, programs, your training plan and exercise search); nutrition (food log entries, nutrition
              totals, water and fasting); body weight history; recovery and sauna sessions; and device health data
              (steps, sleep, resting heart rate, heart-rate variability and device-recorded activities). It can
              propose changes to those categories, which Saker applies only after you approve them. To prevent
              abuse, Saker keeps a short-lived count of your assistant requests in Upstash Redis.
            </p>
            <p>
              Your key is kept only in your browser, for this tab or, if you choose &quot;Remember on this
              device&quot;, until you remove it in Settings. Saved conversations are also kept only in your browser,
              and you can clear them on the Assistant page. Removing the key or clearing conversations does not
              delete what the provider already received.
            </p>
          </Section>

          <Section title="Basic AI on Your Phone (Optional, Free)">
            <p>
              On phones that have their own AI model (Apple Intelligence on supported iPhones, Gemini Nano on
              supported Android phones), you can choose <strong className="text-white">Basic AI</strong> in{' '}
              <strong className="text-white">Settings &gt; AI assistant</strong>. It is off until you pick it. It
              can turn a meal you describe into food entries, tidy a scanned nutrition label, read a recipe from a
              web address, and answer short questions about your day and week in plain words.
            </p>
            <p>
              The AI model runs on your phone, from your phone&apos;s own operating system. Saker does not send your
              messages or data to an AI company for Basic AI, and does not store your questions or the answers. The
              results still use Saker&apos;s normal features: matching a described meal to foods searches Saker&apos;s
              food database and Open Food Facts, as any food search does, and reading a recipe link fetches that
              page from your phone. Apple or Google provides the on-device model under their own terms.
            </p>
            <p>
              If you have Saker Pro or your own API key, you can also switch on{' '}
              <strong className="text-white">Run quick jobs on this phone</strong>, so small tasks use Basic AI
              instead of the provider you chose.
            </p>
          </Section>

          <Section title="Saker Pro's Built-In AI (Optional, Subscription)">
            <p>
              With a Saker Pro subscription, the AI features in the app (the coach chat, logging food by text, voice
              or photo, recipe import and the plan builder) and the assistant on saker.fit can use Saker&apos;s
              built-in AI instead of your own key. It runs Anthropic&apos;s Claude models (Claude Haiku and Claude
              Sonnet). Your request goes from your device to the Saker API at api.saker.fit, signed in as you, and
              the Saker API sends it to Anthropic with Saker&apos;s own key.
            </p>
            <p>
              <strong className="text-white">What Saker sends to Anthropic.</strong> Only what the request needs:
              your message and the conversation so far; the Saker data the assistant reads for you, only in the
              categories you leave switched on; and, for food logging, the description you type or dictate (as text)
              and any food photo you choose. Photos are resized and have their embedded metadata, such as GPS
              location, removed on your phone before they are sent. Saker does not add your email address or payment
              details to these requests.
            </p>
            <p>
              <strong className="text-white">What Saker keeps.</strong> Saker stores no prompt, reply or photo from
              the built-in AI. A finished reply waits in our server&apos;s memory for up to 30 minutes, so your phone can
              still collect it after it locks or loses its connection. It is never written to storage. To enforce the
              monthly allowance, Saker records, for your account, the month, the
              model used, the number of requests, the number of tokens (units of text) in and out, and the estimated
              cost. Monthly records are kept for 13 months and daily totals for 35 days. Our server logs for these
              requests hold only the model, the outcome, token counts, cost and timing, with no account ID and no
              content.
            </p>
            <p>
              <strong className="text-white">What Anthropic does with it.</strong> Anthropic processes these requests
              for Saker under its commercial terms. Under those terms, as of November 15, 2026, Anthropic does not use
              the data to train its models, and does not keep prompts or replies for these models by default.
              Anthropic may keep them for up to 2 years where the law requires it, or when its automated safety
              systems flag a request for review.
            </p>
            <p>
              You can stop using the built-in AI at any time by choosing your own key, Connect AI, or no assistant.
              Deleting your Saker account deletes the usage records above. It does not delete anything Anthropic kept
              under the exceptions described above.
            </p>
          </Section>

          <Section title="Saker Pro Purchases">
            <p>
              Saker Pro is sold in the iPhone app through the Apple App Store, and in the Android app through Google
              Play once Saker is available there. The store takes the payment under its own terms and privacy
              policy, and Saker never receives your card or bank details. Saker Pro is not sold on saker.fit.
            </p>
            <p>
              Saker uses <strong className="text-white">RevenueCat</strong> to manage subscriptions. When you buy or
              restore Saker Pro, the app gives RevenueCat your Saker account ID (a random identifier, not
              your email address), and the store gives RevenueCat its records of the purchase: the transaction IDs,
              the product, the purchase, renewal, trial and expiry dates, and the price and country of the purchase.
              RevenueCat&apos;s app library also receives technical information such as the device type, operating
              system and app version. RevenueCat then tells Saker&apos;s server whether your subscription is active.
            </p>
            <p>
              Saker stores, with your account: whether Saker Pro is active, the product, the store, whether it is a
              trial, the expiry and billing-grace dates, and a one-way fingerprint (hash) of the store&apos;s original
              transaction ID. Saker does not store receipts, store tokens, card details or the email address you
              paid with. These records are deleted with your Saker account. Apple, Google and RevenueCat keep
              their own purchase records under their policies, for example for tax and accounting.
            </p>
            <p>
              Saker Pro also shows a Pro badge on your profile, which other Saker users can see while your
              subscription is active, unless you choose to hide it.
            </p>
            <p>
              If you use the app with your own or someone else&apos;s Saker server and buy Saker Pro there, the app makes
              a random purchase ID for that server and account, stored only on your device. Saker&apos;s server and
              RevenueCat receive only that random ID and the store&apos;s purchase records, not your account on the other
              server, your email address or your data there. Saker keeps a private record of that ID with the
              subscription details above, and the built-in AI usage records described above, until the subscription
              has ended and the records are no longer needed for billing.
            </p>
          </Section>

          <Section title="Following People on Other Saker Servers">
            <p>
              Anyone can run their own Saker server. You can follow a person on another Saker
              server, and people on other Saker servers can follow you, by entering a full name such as
              name@fit.example.com. These servers are run by other people or organizations, not by Saker LLC, and their
              own privacy notices apply to what they keep.
            </p>
            <p>
              <strong className="text-white">When you follow someone on another server</strong>, Saker&apos;s server
              sends that server your username, your Saker account ID and Saker&apos;s address, so it can confirm the
              follow. While you follow them, Saker fetches the posts that person lets you see and keeps them so they
              show in your feed. If you like or comment on one of those posts, your like or comment, with your
              username, is sent to their server.
            </p>
            <p>
              <strong className="text-white">When someone on another server follows you</strong>, Saker calls that
              server back to check the request is real, and keeps a stand-in account for that person (their username,
              display name, server address and their ID on that server) so normal follow rules apply. Your follow
              approval, blocking and privacy settings work the same as for anyone else. If the follow is accepted, their
              server can fetch what your privacy settings let followers see: your username and display name, your
              recent posts, the photos in them (as links that expire) and recent comments on them. For a post about an
              activity that includes the route map if you left it in (with the start and end hidden as in Saker), the
              pace, elevation, laps and best efforts, and heart rate if you share it. Blocking the person
              or removing them as a follower stops this.
            </p>
            <p>
              When you unfollow someone, remove a follower or delete your account, Saker stops sharing and tells the
              other server, and deletes the copies of their posts it kept for you. Saker cannot delete what another
              server already received; contact that server&apos;s operator for that. You can report posts and accounts
              from other servers in the app, and we may block a server that breaks our rules.
            </p>
            <p>
              <strong className="text-white">Clubs on other servers.</strong> A club can be open to people on other
              Saker servers, if its owner allows it. When you join a club on another server, Saker sends that server
              your username, display name, Saker account ID and Saker&apos;s address so it can confirm you, and your
              club posts go to that server. If you turn on counting your activity in that club, Saker sends only your
              monthly totals for the club&apos;s goals and challenges, never your individual workouts. When someone on
              another server joins a club on Saker, Saker keeps a stand-in account for them as it does for
              followers, and normal club rules, reports and bans apply. Leaving the club, or deleting your account,
              stops this.
            </p>
          </Section>

          <Section title="Moving Your Account to Another Server (Optional)">
            <p>
              If you choose Move to another server or Bring in your old account in the app, your phone signs in to both
              servers and copies your own entries and photos from the old one to the new one. The two servers do not
              contact each other. Data from Garmin is left behind. Your old account stays until you delete it. A server
              run by someone else keeps what you moved there under its operator&apos;s privacy notice.
            </p>
          </Section>

          <Section title="Personal Access Keys (Optional)">
            <p>
              You can make a key in Settings so that your own tools, such as Home Assistant, can read a short summary of
              your day: calories, protein and water against your goals, your last weigh-in, steps and this week&apos;s
              training. A key is read-only, cannot see your food list, photos, notes or friends, and never includes data
              from Garmin. Saker stores the key&apos;s name, its last four characters, a one-way fingerprint of it, and
              when it was made and last used. Anyone who has the key can read the summary, so keep it private; you can
              end a key at any time.
            </p>
          </Section>

          <Section title="Private Cycle Log (Optional)">
            <p>
              The app has a cycle log for periods, symptoms and notes. It is off until you start it in Settings &gt;
              Personal &gt; Cycle log.
            </p>
            <List>
              <li>What you log is encrypted and kept only on that phone. It is never sent to Saker, to other companies or to other Saker servers, so we cannot see it, share it or give it to anyone who asks us for it.</li>
              <li>Nothing else in Saker uses it: not AI, connected assistants, widgets, notifications, posts, your profile, crash reports or your data download. It is not read from or written to Apple Health or Health Connect.</li>
              <li>Saker makes no predictions from it. Do not use it for birth control or to plan a pregnancy.</li>
              <li>There is no backup. If you lose or change your phone, or delete the app, the log is gone.</li>
              <li>You can erase it at any time with Delete my cycle log, by deleting your account in the app on that phone, or by deleting the app. Signing out keeps it on the phone, locked to your account, because there is no other copy. If you delete your account on saker.fit or on another phone, use Delete my cycle log first or delete the app, because we cannot reach the log to erase it.</li>
            </List>
          </Section>

          <Section title="Data Stored on Your Device">
            <p>
              Saker keeps some data on your device so it works offline and loads quickly: preferences, cached profile
              and dashboard data, weather caches, temporary photos, and today&apos;s nutrition totals for the
              home-screen widget. Your sign-in session is kept in the device&apos;s secure storage (Android Keystore or
              iOS Keychain). If you set up the AI assistant in the app, your API keys are kept in the same secure
              storage, and your saved chats are kept encrypted on the device, as described above. The app also keeps
              your crash-report setting and the random identifier used in crash reports. Experiments you set up in the app are kept
              on your phone and are not sent to Saker. Signing out or deleting your
              account clears this data from the device, except the crash-report setting and identifier, the cycle log, which follows the
              rules under Private Cycle Log, recordings of runs you have not saved yet, and your running loops, routes and the streets you ran, which stay on the
              phone for the next time you sign in. Deleting your account in the app on that phone erases those too, and
              so does deleting the app.
            </p>
          </Section>

          <Section title="Crash Reports">
            <p>
              Starting with the first version of the app published on Google Play and the App Store, when the app
              crashes or hits an unexpected error, it sends a crash report to{' '}
              <strong className="text-white">Sentry</strong> (Functional Software, Inc.), which processes it for us as
              a service provider and stores it in the United States. A crash report contains the error type, a
              shortened error message with personal values removed, a technical stack trace, the app version, the
              device model, operating system version, locale and time zone, and a random identifier created for this
              installation of the app. It does not contain your name, email address, account ID, IP address, or any of
              your health, fitness, food or other content. Crash reports are kept for up to 90 days and are used only
              to find and fix problems. You can turn crash reports off at any time in{' '}
              <strong className="text-white">Settings &gt; Privacy &gt; Send crash reports</strong>; when it is off,
              the app sends none.
            </p>
          </Section>

          <Section title="Who We Share Data With">
            <p>We do not sell your personal information, and we do not share it for advertising.</p>
            <p><strong className="text-white">Service providers</strong> that process data for us, only to run Saker:</p>
            <List>
              <li><strong className="text-white">Supabase</strong>: authentication, database, file storage and server functions, hosted in the United States (AWS US East, Ohio).</li>
              <li><strong className="text-white">Vercel</strong>: hosts the saker.fit website and web builder.</li>
              <li><strong className="text-white">Render</strong>: hosts the Saker API at api.saker.fit.</li>
              <li><strong className="text-white">Garmin</strong>: only if you connect Garmin Connect and choose to send planned workouts or running loops to it, as described under Garmin Connect.</li>
              <li><strong className="text-white">Anthropic</strong>: only if you use Saker Pro&apos;s built-in AI. It runs the Claude models that answer those requests, as described under Saker Pro&apos;s Built-In AI.</li>
              <li><strong className="text-white">RevenueCat</strong>: only if you buy Saker Pro. It manages your subscription status, as described under Saker Pro Purchases.</li>
              <li><strong className="text-white">Auth0</strong> and <strong className="text-white">Upstash</strong>: only if you use Connect AI or the Saker Assistant. Auth0 runs the AI connection&apos;s sign-in; Upstash Redis stores connection records and proposals awaiting review, as described under Connect AI, and the assistant&apos;s request counts.</li>
              <li><strong className="text-white">Resend</strong>: sends Saker a notice when someone reports content. It receives the report&apos;s reason, the type and ID of the reported item and the reporter&apos;s account ID, not the reported content or anyone&apos;s email address.</li>
              <li><strong className="text-white">Proton Mail</strong>: sends account emails such as confirmation and password reset. It receives your email address and the message.</li>
              <li><strong className="text-white">GitHub</strong> and <strong className="text-white">Cloudflare</strong>: our backup job runs on GitHub Actions, and the backups are stored in Cloudflare R2. Backups are encrypted before they are stored, and the key is held only by us, offline.</li>
              <li><strong className="text-white">Cloudflare</strong> also serves Event Passport medal images. When the app shows a medal, your device downloads the image from Saker&apos;s medal server on Cloudflare, which sees your IP address as any website does. Street data for running loops and the optional run guide voice are downloaded from Saker&apos;s servers on Cloudflare in the same way, without your account. Medal designs are made from the race&apos;s details (name, place, date and distance), never from your account.</li>
              <li><strong className="text-white">Cloudflare Turnstile</strong>: the sign-in check described under Sign-in check above. It receives your IP address and technical information about your browser or device.</li>
              <li><strong className="text-white">Sentry</strong>: receives the app&apos;s crash reports, as described under Crash Reports, without your name, email address, account ID, IP address or content.</li>
              <li><strong className="text-white">Apple Push Notification service</strong> and, in the Google Play version of the app, <strong className="text-white">Google Firebase Cloud Messaging</strong>: only if you turn on push notifications. They receive your phone&apos;s push token and each push&apos;s short text, and deliver it to your phone. If you use your own Saker server, pushes go through a Saker Cloud relay that receives only a sealed token, the server&apos;s address and a count, never who you are or what happened; the push reads &ldquo;New activity on your Saker server&rdquo;.</li>
            </List>
            <p><strong className="text-white">Third-party services Saker contacts to provide a feature:</strong></p>
            <List>
              <li><strong className="text-white">Open Food Facts</strong>, a public food database: when you scan a barcode, your device sends the barcode to Open Food Facts; when you search foods by name, our server sends your search text to Open Food Facts on your behalf.</li>
              <li><strong className="text-white">OpenStreetMap Nominatim</strong>, <strong className="text-white">Apple Weather</strong> and <strong className="text-white">OpenWeatherMap</strong>: to show weather and air quality, your device sends the location text from your profile to Nominatim to find its coordinates (and, if you tap &ldquo;Use my location&rdquo;, your approximate position rounded to about 1 km, to find your city). When you are signed in, the app asks Saker&apos;s server for the weather: the server rounds the coordinates to about 1 km and asks Apple Weather (WeatherKit), or OpenWeatherMap as a backup, without your account details or IP address. Saker keeps that weather for the rounded place, not for your account, for up to 6 hours. Air quality, race and event weather (which uses the event&apos;s location), and the weather when Saker&apos;s server can&apos;t be reached, come from OpenWeatherMap directly from your device.</li>
              <li><strong className="text-white">Open-Meteo</strong>: only if you use your own Saker server and choose Open-Meteo for weather in the app. Your device then sends the coordinates of the weather place directly to Open-Meteo, which also sees your device&apos;s IP address. Saker doesn&apos;t send your account details.</li>
              <li><strong className="text-white">U.S. Census Bureau</strong> and <strong className="text-white">OpenStreetMap Nominatim</strong> (address search): when you search for where a run starts or where it goes, your device sends them the address or place you typed, so they see it and your device&apos;s IP address. Saker doesn&apos;t send your account details or your location.</li>
              <li><strong className="text-white">OpenFreeMap</strong> (OpenStreetMap map tiles): when Saker shows a route on a map: in your own activity, on the running loop screens, while you record a run, when a route map is added to a post you&apos;re about to share, and when someone opens the map in a post. The device showing the map downloads it for the area on screen, so OpenFreeMap sees that device&apos;s IP address and that area. Saker doesn&apos;t send it your GPS points or account details. A post in the feed shows only a picture of the map, which doesn&apos;t contact OpenFreeMap.</li>
              <li><strong className="text-white">Apple App Store</strong> and <strong className="text-white">Google Play</strong>: if you buy Saker Pro, the store processes the payment and shares the purchase records described under Saker Pro Purchases.</li>
              <li><strong className="text-white">Google ML Kit</strong>: text recognition and barcode scanning run on your device; the images are not sent to Google. ML Kit sends Google information about your device model and operating system, the app&apos;s name and version, an identifier for this installation of the app (which is not meant to identify you), and how the feature performed, for diagnostics and usage analytics. It does not include the images or what was recognized.</li>
            </List>
            <p>These services have their own privacy policies.</p>
            <p>
              <strong className="text-white">An AI assistant you connect</strong> receives the data described under
              Connect AI. <strong className="text-white">The AI provider you choose for the Saker Assistant</strong>{' '}
              receives your messages and the data described under Saker Assistant, directly from your browser.{' '}
              <strong className="text-white">Anthropic</strong> receives the requests described under Saker Pro&apos;s
              Built-In AI, through Saker, when you use the built-in AI.{' '}
              <strong className="text-white">Other Saker users</strong> see what you choose to make
              visible: your public profile fields, posts and comments. <strong className="text-white">Apple Health and
              Health Connect</strong> receive the weight and nutrition entries you create in Saker, when sync is on, and
              activities you record in Saker, if you turn that on.
            </p>
            <p>
              <strong className="text-white">The AI provider you choose for the assistant in the app</strong> receives
              your messages and the data you allow, directly from your device, as described under AI Assistant in the
              App. <strong className="text-white">Leaderboards and Event Passport:</strong> people who follow you can
              see your display name, profile photo and best weight lifted for an exercise on that
              exercise&apos;s leaderboard, if your privacy settings let them see your workouts. Your Event Passport
              entries, including the event&apos;s place, are shown to others according to the Passport visibility you
              choose (public, followers or private).{' '}
              <strong className="text-white">XP, levels and badges:</strong> Saker computes your XP, level, streaks
              and badges from the activity you log. Other people see your level and badges only if you turn on
              sharing your progression, and never your nutrition, fasting or body badges.
            </p>
            <p>
              <strong className="text-white">Legal and safety.</strong> We may disclose information if required by
              law, or to protect the rights and safety of users and the service, or as part of a business transfer
              such as a sale or merger, in which case this policy continues to apply to your data.
            </p>
          </Section>

          <Section title="Health Data">
            <p>
              Health data from Apple Health or Health Connect, and the health and fitness data you enter, is used only
              to provide and improve Saker&apos;s features for you. We do not:
            </p>
            <List>
              <li>use it for advertising or marketing;</li>
              <li>sell it, or share it with data brokers or information resellers;</li>
              <li>use it to decide eligibility for credit, insurance or employment;</li>
              <li>share it with anyone except the service providers above (including Anthropic, only when you use Saker Pro&apos;s built-in AI), other users (including approved followers on other Saker servers) when you share it in a post or your sharing settings let them see it, an AI assistant you connect and approve, or the AI provider you choose for the Saker Assistant or for the AI assistant in the app, only in the categories you allow.</li>
            </List>
            <p>
              Data from Garmin has stricter rules, described under Garmin Connect: it never goes to an AI provider you
              choose with your own key, to an AI assistant you connect, or to other Saker servers.
            </p>
            <p>
              People at Saker do not read your health data unless you ask us to (for example for support), it is
              needed for security, or the law requires it. Saker&apos;s use of information received from Health Connect
              follows the Health Connect Permissions policy, including its Limited Use requirements. HealthKit data is
              not stored in iCloud.
            </p>
            <p>
              You can disconnect at any time in Saker or in the Apple Health or Health Connect settings.
              Disconnecting stops new reads; data already imported stays in your Saker account until you delete it or
              your account.
            </p>
          </Section>

          <Section title="Garmin Connect (Optional)">
            <p>
              You can connect your Garmin Connect account in the app under{' '}
              <strong className="text-white">Settings &gt; Health &gt; Garmin</strong>. Garmin Connect works with
              Saker Cloud accounts only (not with a self-hosted Saker server). You sign in on Garmin&apos;s own page and
              choose there what Saker may receive. Garmin handles your data on its side under the{' '}
              <a href="https://www.garmin.com/privacy/connect" className="text-primary hover:underline">
                Garmin Connect privacy notice
              </a>
              .
            </p>
            <p><strong className="text-white">What Garmin sends to Saker</strong>, from the day you connect onward:</p>
            <List>
              <li>
                activities you record on your Garmin device: type, name, start time, duration, distance, calories,
                pace and speed, heart rate, cadence, power, elevation, steps, laps, the GPS route and the device name;
              </li>
              <li>
                daily health summaries: steps, distance, calories, resting heart rate, stress, Body Battery, sleep
                (duration, stages and score), heart-rate variability, VO2 max and fitness age.
              </li>
            </List>
            <p>
              <strong className="text-white">What Saker sends to Garmin.</strong> Only if you agree in the app: the
              planned workouts you choose to send (name, date, steps, targets, sets, reps and weights), so they appear
              on your Garmin calendar and watch. Don&apos;t send them if you aren&apos;t allowed to upload data to your
              Garmin Connect account. You can stop at any time with{' '}
              <strong className="text-white">Stop sending workouts to Garmin</strong> in Settings &gt; Health &gt;
              Garmin; workouts already sent stay in Garmin Connect until you remove them there.
            </p>
            <p>
              <strong className="text-white">Running loops.</strong> If you agree to it separately and tap Send to
              Garmin on a loop or a route to a place, Saker sends it (name, route, distance and climb) to your Garmin Connect account
              as a course for your watch. The route shows where you start, which may be your home. It passes through
              Saker&apos;s server, which does not keep it. You can stop with{' '}
              <strong className="text-white">Stop sending loops to Garmin</strong> in the same place; loops already
              sent stay in Garmin Connect until you delete them there.
            </p>
            <p>
              <strong className="text-white">How Saker uses Garmin data.</strong> Only to provide Saker&apos;s features
              to you: your activity log and activity details (charts, laps and route), checking off planned workouts,
              your recovery numbers, readiness and weekly report. If you also use Apple Health or Health Connect,
              Saker keeps one copy of each activity and prefers Garmin&apos;s numbers. Garmin data appears in a post
              only if you share that post, and only to the people you choose on Saker Cloud. When you
              share an activity with a route, Saker adds a route map to the post if your sharing settings let the
              post&apos;s audience see your activities. You see the map before you share, you can turn{' '}
              <strong className="text-white">Route map</strong> off, and Saker remembers your choice for next time.
              People who can see the post can open the map, move it and zoom in. By default the map hides the start and
              end of the route (200 m, 500 m or 1 km, your choice), and the hidden part isn&apos;t stored with the post;
              you can switch that off to show the whole route. Removing the map picture or deleting the post also
              deletes the route stored with it.
            </p>
            <p><strong className="text-white">What Saker never does with Garmin data:</strong></p>
            <List>
              <li>sell it, rent it, or use it for advertising or marketing;</li>
              <li>send it to other Saker servers (followers on another server do not receive posts with Garmin data);</li>
              <li>use it, or anything made from it, to train, test or improve any AI model, or let anyone else do so;</li>
              <li>give it to the AI provider you choose with your own key (in the app or on saker.fit) or to an AI assistant you connect with Connect AI. Saker&apos;s server leaves Garmin data out of what those can read.</li>
            </List>
            <p><strong className="text-white">Who receives or processes Garmin data:</strong></p>
            <List>
              <li><strong className="text-white">Supabase</strong> (database, United States, AWS US East, Ohio): stores it in your account.</li>
              <li><strong className="text-white">Render</strong> (hosts the Saker API at api.saker.fit): receives Garmin&apos;s deliveries and keeps your Garmin sign-in, encrypted.</li>
              <li><strong className="text-white">Vercel</strong> (hosts saker.fit): passes your activities to you when you view them on the website.</li>
              <li><strong className="text-white">GitHub</strong> and <strong className="text-white">Cloudflare</strong>: run and store Saker&apos;s backups, which are encrypted before they are stored, with a key only we hold.</li>
              <li><strong className="text-white">Anthropic</strong>: only if you use Saker Pro&apos;s built-in AI and allow it to read your device health, as described below.</li>
              <li><strong className="text-white">Garmin</strong>: the planned workouts and running loops you choose to send.</li>
              <li><strong className="text-white">Other Saker users</strong> on Saker Cloud: only what you share in a post, under your privacy settings.</li>
            </List>
            <p>
              <strong className="text-white">AI transparency statement.</strong> Garmin data is processed by AI in
              only two cases, and only with your explicit consent. (1) <strong className="text-white">Saker Pro&apos;s
              built-in AI</strong>: when you ask it something, Saker may send the Garmin data the request needs
              (activities and daily numbers) to Anthropic, which runs the Claude models, but only if you switched on
              the Device health category when you agreed to the built-in AI. Anthropic does not use this data to train
              its models, and Saker keeps no prompts or replies, as described under Saker Pro&apos;s Built-In AI.
              (2) <strong className="text-white">Basic AI on your phone</strong>, where your phone supports it: the
              AI model runs on your device, and Saker sends no Garmin data to any AI company for it. You can withdraw your consent at any time in{' '}
              <strong className="text-white">Settings &gt; AI assistant</strong> by switching off Device
              health or turning the AI off; Saker then stops giving Garmin data to it. No other AI receives Garmin data.
            </p>
            <p>
              <strong className="text-white">Your controls.</strong> You can see your Garmin data in the app and on
              saker.fit and delete any activity. To correct Garmin data, fix it in Garmin Connect (changes Garmin sends
              update Saker), or delete it in Saker, or email us and we will correct it. You can disconnect at any time in
              Settings &gt; Health &gt; Garmin or by removing Saker in Garmin Connect. Disconnecting stops new data and
              clears your consent to send workouts; data already received stays in your account until you delete it
              or your account. Deleting your Saker account deletes all Garmin data, your Garmin sign-in and the record
              of workouts sent. Your Garmin data is in the download on saker.fit described under Your Choices and Rights,
              or email{' '}
              <a href="mailto:support@saker.fit" className="text-primary hover:underline">support@saker.fit</a> from
              your account&apos;s email address for a copy.
            </p>
          </Section>

          <Section title="How Long We Keep Data">
            <p>
              We keep your data for as long as you have an account, unless you delete it sooner. When you delete an
              entry, a post, a photo or your account, it is removed from our live database and storage immediately.
            </p>
            <p>
              We keep encrypted backups so we can recover from failures. Backups are taken at least once a day and each one
              is deleted after 31 days, so deleted data is gone from all backups within 31 days.
            </p>
            <p>Crash reports are kept for up to 90 days.</p>
            <p>Our hosting providers&apos; technical logs, such as request logs, are kept for up to 7 days.</p>
            <p>
              Saker Pro&apos;s built-in AI usage records are kept for 13 months (daily totals for 35 days). Saker Pro
              subscription records are kept while you have an account.
            </p>
            <p>When you delete your account, a few records are kept:</p>
            <List>
              <li>foods you added to the shared food database stay available to other users, without your account ID, and reports of incorrect food data are kept without your account ID;</li>
              <li>a record that your account deletion was requested and completed, so we can show that it happened. It holds your account ID and the dates, and no IP address or device information;</li>
              <li>safety and moderation records, for 365 days and then deleted. Reports others made about you keep only the account ID, reason, outcome and dates. If we took action on your account or content (for example hid a post or suspended your account), the report, the reported content and our decision are kept so the action can be enforced and reviewed;</li>
              <li>if your account was suspended when you deleted it, a one-way coded fingerprint of your email address (not the address itself) for 365 days, so a new account with the same email address starts with the same suspension.</li>
            </List>
          </Section>

          <Section title="Deleting Your Data and Your Account">
            <p>
              In the app: <strong className="text-white">Settings &gt; Account &gt; Delete Account</strong>; you will
              be asked to enter your password again. On the web:{' '}
              <Link href="/delete-account" className="text-primary hover:underline">saker.fit/delete-account</Link>{' '}
              while signed in. Deletion is permanent. It removes your sign-in, profile, all your training, nutrition,
              health and social data, and your uploaded photos. If you cannot sign in, email us from your
              account&apos;s email address and we will help after verifying it is you. More detail is on{' '}
              <Link href="/account-deletion" className="text-primary hover:underline">saker.fit/account-deletion</Link>.
            </p>
            <p>
              Deleting your Saker account does not delete data in Apple Health, Health Connect, an AI assistant you
              connected, the AI provider you used with your own key, Garmin Connect (workouts and loops you sent there), other Saker
              servers that already received your posts, or other apps you shared to. Manage that data in those services.
            </p>
            <p>
              Deleting your Saker account or the app does not cancel a Saker Pro subscription. Cancel it in your App
              Store or Google Play account, or you may keep being charged.
              See the{' '}
              <Link href="/refund-policy" className="text-primary hover:underline">refund policy</Link>.
            </p>
          </Section>

          <Section title="Your Choices and Rights">
            <p>
              You can view and edit your data in Saker, change your profile&apos;s visibility, choose who sees each
              post, block other users, disconnect health sync or a connected AI assistant, turn off crash reports,
              and delete individual entries or your whole account.
            </p>
            <p>
              Saker is offered in the United States. Depending on your state, you may have the right to know what
              personal information we hold about you, to get a copy of it, to correct it, and to have it deleted. You
              can edit your data or delete your account yourself in Saker. To get a copy of your data, sign in on
              saker.fit and open <strong className="text-white">Import &amp; export &gt; Download everything</strong>{' '}
              for a file with the records your account holds, your posts and your photos. The file says what it
              leaves out. For a complete copy or anything else, email{' '}
              <a href="mailto:support@saker.fit" className="text-primary hover:underline">support@saker.fit</a>{' '}
              from your account&apos;s email address. We will verify the request and answer within 45 days. We will not
              treat you differently for using these rights. We do not sell or share personal information for
              cross-context behavioral advertising, and we do not use sensitive personal information to infer
              characteristics about you.
            </p>
          </Section>

          <Section title="Security">
            <p>
              Data is encrypted in transit (HTTPS). Access to your data in our database is restricted to your account
              by row-level security. Backups are encrypted. No system is perfectly secure; we will notify affected
              users of a breach as required by law.
            </p>
          </Section>

          <Section title="Children">
            <p>
              Saker is not intended for children. You must be at least 13 to use it. If we learn that an account
              belongs to someone under 13, we delete it and its data.
            </p>
          </Section>

          <Section title="Changes to This Policy">
            <p>
              If we make material changes, we will update this page and the date above, and email you before the
              change applies.
            </p>
          </Section>

          <Section title="Contact Us">
            <p>
              Questions about this policy or a privacy request:{' '}
              <a href="mailto:support@saker.fit" className="text-primary hover:underline">support@saker.fit</a>.
            </p>
          </Section>
        </div>
      </div>
    </div>
  );
};

export default PrivacyPolicy;
