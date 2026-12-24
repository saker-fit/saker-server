// ─── Blog Post Shape ────────────────────────────────────────────

export interface ContentSection {
    heading: string;
    body: string[];
}

export interface BlogPost {
    slug: string;
    title: string;
    subtitle: string;
    date: string;
    readTime: string;
    tags: string[];
    heroGradient: [string, string];
    content: ContentSection[];
}

// ─── Manifesto Posts ────────────────────────────────────────────

const BLOG_POSTS: BlogPost[] = [
    // ── Post 1: The Problem ────────────────────────────────────
    {
        slug: 'why-we-built-saker',
        title: 'Why We Built Saker',
        subtitle:
            'We got tired of copying numbers into spreadsheets just to see our own trends. So we built the tool we actually wanted to use.',
        date: '2026-02-24',
        readTime: '5 min',
        tags: ['Origin Story', 'Data Ownership', 'Manifesto'],
        heroGradient: ['#EF4444', '#991B1B'],
        content: [
            {
                heading: 'We Were the Problem',
                body: [
                    'A few years ago, our training setup looked like this: log sets in a phone app, export a CSV at the end of the month, paste it into Google Sheets, and spend an hour writing formulas to calculate estimated 1RMs, DOTS scores, and volume load trends. We had a separate tab for bodyweight, another for Acute:Chronic Workload Ratios (ACWR), and a color-coded matrix just to track our periodization phases.',
                    'It worked. Barely. But every time we wanted to answer a simple question like, "Is my squat actually progressing, or is my running volume just masking my recovery?" it turned into a 30-minute spreadsheet project.',
                    'We kept thinking: why does this have to be so hard? The data exists. We logged it. It is sitting right there. Why can\'t something just do the math for us?',
                ],
            },
            {
                heading: 'The Gap We Kept Running Into',
                body: [
                    'Phone apps are great for logging. You are resting between sets, you punch in the weight, and you move on. That interaction needs to be fast, and it needs to fit in one hand.',
                    'But when you want to zoom out and look at the big picture, a phone screen is the wrong tool. You want to see volume load across an entire mesocycle. You want DOTS plotted over six months. You want to compare your ACWR curve against your injury history to see exactly where you overreached.',
                    'That is big-screen work. That is "sit down with a coffee and dig in" work.',
                    'We couldn\'t find anything that handled both sides well. You either got a great mobile logger with shallow analytics, or a complex analysis tool that expected manual data entry. Nothing connected the two in a way that respected the data.',
                ],
            },
            {
                heading: 'The Hybrid Pivot',
                body: [
                    'Saker came out of our own frustration. We wanted a mobile app that was frictionless on the gym floor, connected to a bigger screen where the same data could be planned and reviewed.',
                    'The first version was honestly just for us. We added .fit file import because we were already wearing GPS watches, and we were frustrated that our endurance data and our heavy barbell work lived in different places. We wanted our runs and rides in the same place as our lifting volume, so we could look at endurance work and strength work together.',
                    'Once we had that pipeline working for ourselves, we realized other hybrid athletes probably had the exact same itch. The same fragile spreadsheets. The same "I know this data exists, but I can\'t get it to talk to each other" feeling.',
                ],
            },
            {
                heading: 'What We Actually Wanted',
                body: [
                    'When we decided to turn this into a real product, we wrote down three rules.',
                    'Your data is yours. You can download your training history and delete your account whenever you want. If you ever stop using Saker, your history leaves with you.',
                    'AI proposes, you decide. If an AI assistant suggests a change to your plan, you see exactly what will change and approve it before anything is saved.',
                    'Each screen does its own job. Phone for logging. Web for planning and review. One account connecting it all.',
                    'That was the whole thesis. It\'s why we built Saker.',
                ],
            },
        ],
    },

    // ── Post 2: The System ─────────────────────────────────────
    {
        slug: 'how-saker-works',
        title: 'How Saker Actually Works',
        subtitle:
            'Mobile app for the gym floor. Web for planning and review. Here is how the pieces fit together.',
        date: '2026-02-21',
        readTime: '6 min',
        tags: ['Product', 'Workflow', 'Deep Dive'],
        heroGradient: ['#3B82F6', '#1D4ED8'],
        content: [
            {
                heading: 'The Mobile App: Built for Between Sets',
                body: [
                    'The Saker mobile app does one thing really well: it gets out of your way while you train. You open it, you see today\'s session, you log your sets, and you move on.',
                    'While you train, the screen shows the workout and what comes next. Nothing else competes for your attention.',
                    'If you are following a structured plan, the app shows you exactly what is scheduled: exercise, sets, reps, RPE target, and rest periods. You execute the session and log the actuals. If you are training freeform, you can log anything on the fly.',
                    'The mobile app is free. We wanted the daily logging tool to be completely frictionless, because the data you generate on the floor is what makes the rest of the system useful.',
                ],
            },
            {
                heading: 'Saker on the Web: The Bigger Screen',
                body: [
                    'This is where you step back. Sign in on the web and you get a calendar of your plan, your activity history, and a Performance page built from the work you have logged.',
                    'Performance shows estimated one-rep maxes for your lifts, your best running efforts, personal records, and scores for strength and endurance side by side, so you can see whether one is moving at the expense of the other.',
                    'Runs and rides arrive from Apple Health or Health Connect, from Garmin Connect if you connect it in the app, or from a .fit file you upload, and land next to your strength work. Coming from another app? Importers for Hevy, Strong, MacroFactor and Strava bring your history with you.',
                    'It is free, like the app. The only paid part is optional: built-in AI and a few extras.',
                ],
            },
            {
                heading: 'The Plan Builder and Your AI',
                body: [
                    'Let\'s talk about how planning actually works in Saker, because we do things differently.',
                    'We don\'t use AI to spit out generic, cookie-cutter templates. When it\'s time to build a new block, you use our web-based Plan Builder to map out your mesocycle on a proper screen, or you brainstorm with an outside AI (like ChatGPT) and bring that plan into the Builder.',
                    'You can also connect an AI assistant to your Saker account. It can read your plan and your logged training, then suggest changes.',
                    'The assistant never edits your plan on its own. Every suggestion arrives as a preview that shows what would change, and nothing is saved until you approve it.',
                    'Plan on the web. Execute on your phone. Review on the web.',
                ],
            },
            {
                heading: 'Zero Lock-In',
                body: [
                    'We use a cloud account to keep your phone and the web in sync. But we don\'t hold your history hostage.',
                    'You can download your data on saker.fit under Import & export, and export your programs as portable .saker files. Process them with your own scripts. Move to another tool if you outgrow us.',
                    'You did the work. You own the numbers.',
                ],
            },
        ],
    },

    // ── Post 3: AI Plan Building ──────────────────────────────
    {
        slug: 'ai-built-training-plans',
        title: 'AI-Built Training Plans, Actually Tracked',
        subtitle:
            'Tell an AI about your bad knee, your 5K goal, and your four-week deadline. Now you need somewhere to put that plan. That is where Saker comes in.',
        date: '2026-02-26',
        readTime: '6 min',
        tags: ['AI', 'Plan Building', 'Product'],
        heroGradient: ['#8B5CF6', '#6D28D9'],
        content: [
            {
                heading: 'AI Is Already Your Coach',
                body: [
                    'Here is a conversation that is happening thousands of times a day right now. Someone opens ChatGPT, Claude, or Gemini and types: "I have a bad right knee and mild shoulder impingement. Build me a 12-week strength program that avoids heavy barbell squatting and overhead pressing." And the AI does it. It gives you a periodized block with goblet squats, belt squats, landmine presses, and cable work. It\'s thoughtful. It accounts for your constraints.',
                    'Or maybe the prompt is different: "I signed up for a 5K in four weeks and I haven\'t run in two years. Give me a realistic plan to finish without destroying myself." And you get a sensible ramp-up with walk-run intervals, two easy runs per week, and a long effort on the weekend. It\'s not going to win you a podium, but it respects where you actually are.',
                    'This is not hypothetical. People are doing this right now, and the plans they get back are genuinely useful. The AI can ask follow-up questions about your schedule, your equipment access, your injury history, and build something tailored in seconds.',
                    'The problem is what happens next.',
                ],
            },
            {
                heading: 'The Plan Goes Nowhere',
                body: [
                    'You get this beautiful, personalized training plan from an AI. It is sitting in a chat window. Now what?',
                    'Most people screenshot it. Or copy-paste it into Apple Notes. Or print it out and tape it to their fridge. A few dedicated people manually type every session into their workout app, one exercise at a time, across four or eight or twelve weeks of programming.',
                    'By the time you are done transcribing the plan, you have already lost half the motivation to start it.',
                    'And even if you do get it into an app, the plan just sits there as a static checklist. Your app doesn\'t know why the AI chose belt squats over back squats. It doesn\'t know about your knee. It doesn\'t know that the AI specifically structured your volume to ramp conservatively because you told it about your injury history. The context is gone. The plan is just a list of exercises now.',
                ],
            },
            {
                heading: 'Real Use Cases We Keep Seeing',
                body: [
                    'Let\'s talk about the kinds of plans people are building with AI, because this is not just generic "push, pull, legs" stuff.',
                    'Injury-aware programming: "I tore my left ACL eighteen months ago and I\'m cleared for full activity, but my physio wants me to keep single-leg work dominant for another cycle. Build a lower body program around that." The AI will prioritize Bulgarian split squats, step-ups, and single-leg RDLs. It\'ll keep bilateral squatting light and position it later in the session. Try getting that from a pre-made template.',
                    'Dual-constraint plans: "My right shoulder can\'t go overhead and my left knee hurts at deep flexion angles. I still want to get stronger." The AI navigates both constraints simultaneously, floor presses instead of overhead press, leg press at a limited range instead of deep squats, and builds a program that respects both issues while still driving progressive overload.',
                    'Time-crunched race prep: "I have a 5K in four weeks. I\'ve been lifting three days a week for the past year but I haven\'t run since college. What\'s realistic?" The AI knows not to throw you into a high-mileage plan. You get two easy runs, one walk-run interval session, and your strength days restructured so your legs aren\'t smoked before your running days. That kind of context-aware scheduling is exactly what a good coach does.',
                    'Post-rehab return to training: "I just finished six weeks of physical therapy for a rotator cuff issue. My PT cleared me for light pressing. Build me a progressive return plan that starts conservative." The AI starts with band work and light dumbbell pressing, progresses to cable work, and doesn\'t introduce barbell bench until week six. It builds in the patience that most athletes don\'t have on their own.',
                    'Hybrid competing goals: "I want to add 20 pounds to my bench press while also dropping my 5K time from 28 minutes to 25. I can train five days a week." This is where AI really shines, because it understands the interference effect. It\'ll structure your week so your heavy bench days and your hard running sessions are spaced far enough apart that neither one cannibalizes the other. Upper body pressing gets prioritized early in the week when you\'re fresh, your tempo run slots in mid-week with a recovery day on each side, and your long easy run sits on the weekend away from your heavy pull day. A generic template would never account for that kind of session-level scheduling conflict.',
                    'Training around a fast or caloric restriction: "I\'m doing a 72-hour fast next week and I still want to train. What should my sessions look like so I don\'t wreck myself?" The AI dials everything back intelligently. It drops volume by 40-50%, removes heavy compounds that spike cortisol, and shifts the focus to lighter, neural-maintenance work like tempo sets and controlled eccentrics. It knows you don\'t have the glycogen to grind through heavy squats on day two of a fast, so it programs something that keeps the movement patterns sharp without digging a recovery hole you can\'t climb out of. After the fast, it can ramp you back up progressively instead of throwing you straight back into your normal loading.',
                ],
            },
            {
                heading: 'Why We Needed the Bridge',
                body: [
                    'We kept watching this pattern: people generating legitimately smart, personalized plans with AI, and then having absolutely no way to track them.',
                    'That is why Saker supports .saker plan files and our web-based Plan Builder. The idea is simple. You brainstorm your plan however you want, whether that\'s chatting with an AI, working with a coach, or building it from scratch. Then you drop it into Saker\'s ecosystem and every session, every exercise, every set and rep target flows straight to your phone.',
                    'But here\'s the piece that actually matters: the plan isn\'t just a static schedule anymore. Once it\'s inside Saker, it\'s connected to your real data. When you execute sessions on the mobile app, your actuals get logged against the plan\'s targets. On the web, the calendar shows what the plan prescribed next to what you actually did.',
                    'Your AI built you a conservative ramp because of your knee? Connect that assistant to Saker and it can read how the block is actually going, then propose an adjustment. You see the change and approve it before anything is saved. The plan and the data live in the same system.',
                ],
            },
            {
                heading: 'The Full Loop with AI Plans',
                body: [
                    'Here is what this actually looks like end to end.',
                    'You sit down and have a conversation with your AI of choice. You tell it about your goals, your injury history, your schedule, and your equipment. It builds you a four-week or eight-week block. You take that plan and drop it into the Saker web Plan Builder, or export it as a .saker file directly.',
                    'The plan syncs instantly to your phone. Monday morning, you open the Saker mobile app and your first session is waiting for you, tailored around your constraints. You execute it, log your sets, and move on with your day.',
                    'At the end of the week, you open Saker on the web. You can see which sessions you completed, your recent activities, and how your lifts and runs are trending. Your runs come in from your watch through Apple Health, Health Connect or Garmin Connect, so they sit next to your strength work.',
                    'The AI built the plan. Saker makes it trackable, executable, and reviewable. That is the bridge that was missing.',
                ],
            },
            {
                heading: 'Plans Should Be Smart, Not Static',
                body: [
                    'The fitness industry spent years selling static 12-week PDFs. Then apps came along and turned those PDFs into slightly more interactive checklists. AI changes the game because now anyone can get a plan that actually responds to their individual constraints, whether that\'s a busted knee, a time crunch, or a complicated training history.',
                    'But the plan is only as good as your ability to follow it and learn from it. If your AI-built plan disappears into a notes app and you\'re manually checking boxes, you\'re leaving all the value on the table.',
                    'Saker exists to close that gap. Build your plan however you want. Use AI, use a coach, use our templates, use a napkin. Once it\'s in Saker, it becomes a living part of your training data, connected to your history, your analytics, and your performance trends.',
                    'Your AI coach gave you their best plan. Now let\'s actually track it.',
                ],
            },
        ],
    },

    // ── Post 4: The Positioning ────────────────────────────────
    {
        slug: 'athletes-building-for-athletes',
        title: 'Athletes Building for Athletes',
        subtitle:
            'We train with this every day. That matters more than any pitch deck or product roadmap.',
        date: '2026-02-17',
        readTime: '5 min',
        tags: ['Culture', 'Manifesto', 'Why Saker'],
        heroGradient: ['#22C55E', '#15803D'],
        content: [
            {
                heading: 'We Use This Every Day',
                body: [
                    'The team that builds Saker trains with Saker. Our block periodization lives in .saker files. Our meet prep and race tapers run through our own analytics. When we fix a bug, it\'s usually because one of us got frustrated by it mid-session on a Tuesday morning.',
                    'That shapes the product in ways that are hard to fake. When you build for yourself first, you don\'t need a focus group to know that a three-tap workflow is too slow when you\'re resting between heavy sets. You just know, because you\'re staring at your phone while your heart rate comes down from a set of squats.',
                    'When you reach out to us, you\'re talking to someone who was in the gym or out on the road yesterday using the exact same software.',
                ],
            },
            {
                heading: 'The Hybrid Problem',
                body: [
                    'We didn\'t build this just to be another workout log. We built Saker because hybrid training is a massive balancing act, and most apps don\'t get it.',
                    'You can\'t just mash a powerlifting program and a triathlon prep together and hope for the best. You need to know if your lifting volume is going to fry your legs right before your long run. We wanted one system that holds the strength work and the endurance work together, so you can see the whole week before you commit to it.',
                ],
            },
            {
                heading: 'The Full Loop',
                body: [
                    'Here is what a typical week looks like in the Saker ecosystem.',
                    'Sunday night: You\'re dialing in your next training block. Maybe you used an outside AI to help map out your progression, or you built it in our web Plan Builder. With the whole week laid out, you notice your heavy deadlift day is sitting a little too close to your threshold run. You bump the run back a day and send the updated plan to your phone.',
                    'Monday through Saturday: You open the Saker mobile app, see the planned session, and execute. Between sets, you\'re just tapping numbers. It\'s built to be invisible so you can focus on the work.',
                    'Sunday morning: You sit back down at a bigger screen. The calendar shows what you completed. Your squat estimated one-rep max ticked up, and your running efforts are on target. Everything is visible without wrestling with a spreadsheet.',
                    'Plan. Execute. Review. Adjust. Phone for the gym, web for the plan.',
                ],
            },
            {
                heading: 'Free Where It Counts',
                body: [
                    'Saker is free to use, on your phone and on the web: logging, plans, food, health sync, social and the Event Passport, with no ads and no limits on tracking.',
                    'The one paid option, Pro in the app, pays for the built-in AI, which costs us money every time it runs, plus a few extras like colour themes. Bring your own AI key or connect your own ChatGPT or Claude and that stays free. What you have logged stays yours either way.',
                    'If you are trying to balance strength and endurance without running yourself into the ground, Saker was built for you.',
                    'That\'s the whole pitch.',
                ],
            },
        ],
    },
];

// ─── Accessors ──────────────────────────────────────────────────

export function getBlogPosts(): BlogPost[] {
    return BLOG_POSTS;
}

export function getBlogPost(slug: string): BlogPost | undefined {
    return BLOG_POSTS.find((p) => p.slug === slug);
}
