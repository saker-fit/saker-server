import Link from "next/link";
import type { ReactNode } from "react";

import CopyBlock from "@/components/public/CopyBlock";
import PublicPage from "@/components/public/PublicPage";
import { appDownloadLinks, hasAnyDownload } from "@/lib/app-download";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

// Matches Saker Community Server 0.10.2, the published release. Check this
// page against server/community/README.md when a new one goes out.
const REPOSITORY = "https://github.com/saker-fit/saker-server";
const MANUAL = `${REPOSITORY}/blob/main/server/community/README.md`;

const TRY_IT = `git clone https://github.com/saker-fit/saker-server.git
cd saker-server/server/community
./setup.sh --quick-tunnel
./start.sh`;

const AGENT_PROMPT = `Set up a Saker Community Server on this computer by following ${REPOSITORY}/blob/main/AGENTS.md (clone the repository, then read AGENTS.md in it). Ask me before installing anything or answering the optional questions, and never show me the .env file.`;

const WAYS: { name: string; good: string; needs: string; flag: string }[] = [
  { name: "Quick try", good: "Testing. The address changes each time it restarts", needs: "Nothing but Docker", flag: "--quick-tunnel" },
  { name: "Tailscale Funnel", good: "Keeping it, free, at an address that stays the same", needs: "A free Tailscale account", flag: "--tailscale-funnel" },
  { name: "Private Tailscale", good: "Only your own devices, nothing on the internet", needs: "Tailscale on the computer and every phone", flag: "--tailscale" },
  { name: "Your own domain", good: "A domain you own", needs: "Ports 80 and 443 open to the computer", flag: "none" },
  { name: "Cloudflare Tunnel", good: "Your own domain with no open ports", needs: "The domain on Cloudflare", flag: "--cloudflare-tunnel" },
];

export const metadata = publicPageMetadata({
  path: "/self-host",
  title: "Self-Host Your Fitness Tracker",
  description: "Run your own Saker server with Docker and keep your workouts, food and health data on your own computer. Free and open source.",
});

const linkClass = "font-medium text-white underline underline-offset-4 hover:text-primary";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 text-base leading-7 text-slate-300">
      <h2 className="text-2xl font-semibold text-white">{title}</h2>
      {children}
    </section>
  );
}

export default function SelfHostPage() {
  const released = hasAnyDownload(appDownloadLinks());
  return (
    <PublicPage
      title="Run your own Saker server"
      intro="Keep your workouts, food and health data on a computer you control. The server is free and open source, and the normal Saker app connects to it."
      path="/self-host"
      narrow
    >
      <div className="space-y-14">
        <Section title="Try it in one go">
          <p>
            You need <a href="https://docs.docker.com/get-docker/" className={linkClass}>Docker</a>, Git, 4 GB of free memory, 2 processor cores and
            40 GB of disk. On Windows, run this in Git Bash.
          </p>
          <CopyBlock label="Terminal" text={TRY_IT} />
          <p>
            The first start takes 10 to 20 minutes. It ends by printing your server&apos;s address. This way is for testing: the address changes when the
            computer restarts.
          </p>
        </Section>

        <Section title="Or let an AI agent do it">
          <p>If you use Claude Code, Codex or a similar tool on that computer, paste this:</p>
          <CopyBlock label="Prompt" text={AGENT_PROMPT} wrap />
        </Section>

        <Section title="Connect the app">
          {released ? null : <p>The Saker app is in early access. <Link href="/get-app" className={linkClass}>See where to get it</Link>.</p>}
          <ol className="list-decimal space-y-2 pl-6 marker:font-semibold marker:text-white">
            <li>On the sign-in screen, tap <strong className="text-white">Use my own server</strong>.</li>
            <li>Enter the address and tap <strong className="text-white">Check server</strong>.</li>
            <li>Tap <strong className="text-white">Use this server</strong>, then close Saker and open it again.</li>
            <li>Tap <strong className="text-white">Sign Up</strong>. The account exists only on your server. If it asks for an
              invite code (the usual choice from server version 0.11), run <code className="text-slate-200">./users.sh invite</code> on the computer to make one.
            </li>
          </ol>
        </Section>

        <Section title="Keep it running">
          <p>Phones need a secure (HTTPS) address, so pick how yours gets one. Tailscale Funnel suits most people at home.</p>
          <ul className="divide-y divide-white/5 border-y border-white/5">
            {WAYS.map((way) => (
              <li key={way.name} className="grid gap-x-6 py-4 sm:grid-cols-[11rem_minmax(0,1fr)]">
                <h3 className="font-semibold text-white">{way.name}</h3>
                <div className="text-sm leading-6">
                  <p>{way.good}.</p>
                  <p className="text-slate-400">Needs: {way.needs}.</p>
                  <p className="text-slate-400">Setup option: {way.flag === "none" ? "none" : <code className="text-slate-200">{way.flag}</code>}</p>
                </div>
              </li>
            ))}
          </ul>
          <p>
            <code className="text-slate-200">./update.sh</code> updates the server and backs it up first. <code className="text-slate-200">./backup.sh --schedule</code>{" "}
            makes regular backups on Linux and macOS. Copy them to another computer too. The <a href={MANUAL} className={linkClass}>manual</a> has every step.
          </p>
        </Section>

        <Section title="Before you invite people">
          <ul className="list-disc space-y-2 pl-6 marker:text-slate-500">
            <li>Whoever runs the server can read everything on it. Tell the people who join.</li>
            <li>Use long passwords. From version 0.11, sign-ups are by invite unless you choose otherwise; the quick try is open to anyone with the address. Once everyone has an account, you can close sign-ups: the manual shows how.</li>
            <li>Never delete the <code className="text-slate-200">.env</code> file. It holds the keys to every account.</li>
            <li>You look after updates and backups. We can&apos;t recover data from a server we don&apos;t run.</li>
          </ul>
        </Section>

        <Section title="What is different from Saker Cloud">
          <ul className="list-disc space-y-2 pl-6 marker:text-slate-500">
            <li>Workouts, plans, food, weight, health imports, photos and the feed come from the same app and database design.</li>
            <li>You can follow people and join clubs on other Saker servers. This needs an address that stays the same.</li>
            <li>AI works with your own Anthropic key for everyone on the server, or each person&apos;s own key. From version 0.11 it can also use a model you run yourself with Ollama.</li>
            <li>Garmin Connect, leaderboards and connecting ChatGPT or Claude accounts work only on Saker Cloud.</li>
            <li>The race list starts empty. People can add their own races.</li>
            <li>
              From server version 0.11, you can take an account from one server to another in the app, under{" "}
              <strong className="text-white">Settings &gt; Move to another server</strong>. Garmin data stays behind.
            </li>
          </ul>
        </Section>

        <Section title="Is it open source?">
          <p>
            The server is, under the AGPL-3.0 license. The code is on <a href={REPOSITORY} className={linkClass}>GitHub</a>. The phone app is not open
            source.
          </p>
        </Section>
      </div>
    </PublicPage>
  );
}
