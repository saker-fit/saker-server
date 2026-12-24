import React from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

const LAST_UPDATED = 'December 21, 2026';

const TermsOfService: React.FC = () => {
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
          Terms of Service
        </h1>

        <div className="prose prose-invert prose-slate max-w-none space-y-6 text-slate-300">
          <p className="text-sm text-slate-500 font-mono">
            Last Updated: {LAST_UPDATED}
          </p>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              1. Acceptance of Terms
            </h2>
            <p>
              These Terms of Service apply to Saker mobile applications, saker.fit, the Saker web
              builder, and related services operated by Saker LLC (collectively, the
              &quot;Services&quot;). By creating an account, accessing, or using the Services, you agree
              to these Terms. If you do not agree, do not use the Services.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              2. Accounts and Access
            </h2>
            <p>
              You must be at least 13 years old to use Saker. Some parts of Saker require an account and an
              internet connection. You are responsible for keeping your login credentials secure and for activity
              that happens under your account. You must provide accurate information and keep it reasonably up to
              date. Saker is offered in the United States.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              3. Service Scope
            </h2>
            <p>
              Saker is a fitness app for iPhone and Android, with the saker.fit website, for training,
              nutrition, planning, imports, the Event Passport, and community features such as follows,
              posts, clubs and challenges. Features may differ across iOS, Android, and web, and some
              features may be limited, changed, or removed as the product evolves. We are not obligated
              to keep any particular feature available forever.
            </p>
            <p>
              <strong className="text-white">Other Saker servers.</strong> Anyone can run their own Saker server,
              and you can follow people and join clubs on other servers. Those servers are run by other people or
              organizations, not by Saker LLC; their operators decide their own rules and are responsible for them,
              and we cannot control or delete what another server keeps. If you use the app with a server someone
              else runs, these Terms cover only the app and any Saker Pro subscription you buy, and that
              server&apos;s own terms cover your account and data there.
            </p>
            <p>
              <strong className="text-white">Services from other companies.</strong> Some features connect to
              services Saker does not run, such as Apple Health, Health Connect, Garmin Connect, Open Food Facts,
              weather providers and AI providers you choose. Their own terms apply to them, and we are not
              responsible for their availability or the accuracy of the data they provide.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              4. Saker Pro Subscriptions
            </h2>
            <p>
              Saker Pro is an optional paid subscription. It adds built-in AI that needs no API key, a larger photo
              storage allowance, Pro extras for personalising the app (such as colour themes, home screen icons,
              medal frames and rest-timer sounds), and a Pro badge. Everything that is free in Saker stays free
              without it, including Basic AI on your phone, using the assistant with your own API key, and Connect AI.
            </p>
            <ul className="list-disc list-inside space-y-2 ml-4">
              <li>
                <strong className="text-white">Where you buy it.</strong> Saker Pro is sold in the iPhone app through
                the Apple App Store, and in the Android app through Google Play once Saker is available there. It is
                billed to your store account. Saker Pro works wherever you sign in with the same Saker account. If you
                use the app with a Saker server someone else runs, a subscription you buy there is tied to your store
                account on that phone, not to your account on that server.
              </li>
              <li>
                <strong className="text-white">Price.</strong> The store sets and shows the price, the billing period
                and any taxes in your currency before you confirm. If the price changes, the store tells you first and,
                where its rules or the law require, asks for your consent.
              </li>
              <li>
                <strong className="text-white">Free trial.</strong> New subscribers may get a 7-day free trial when it
                is offered; the store decides who is eligible. Unless you cancel before the trial ends (on the App
                Store, at least 24 hours before), the subscription starts and you are charged.
              </li>
              <li>
                <strong className="text-white">Auto-renewal.</strong> Saker Pro renews automatically at the end of
                each monthly or yearly period, at the price then in effect, until you cancel. On the App Store, turn
                off renewal at least 24 hours before the period ends to avoid the next charge.
              </li>
              <li>
                <strong className="text-white">Cancelling.</strong> Cancel in your App Store or Google Play account
                settings. Deleting the app or your Saker account
                does not cancel the subscription. After you cancel,
                Saker Pro stays on until the end of the period you paid for.
              </li>
              <li>
                <strong className="text-white">Refunds.</strong> For a store purchase, Apple or Google processed the
                payment, so refunds follow their rules, and we cannot issue a store refund ourselves. Our{' '}
                <Link href="/refund-policy" className="text-primary hover:underline">
                  refund policy
                </Link>{' '}
                explains how to ask.
              </li>
              <li>
                <strong className="text-white">AI allowance and fair use.</strong> The built-in AI includes a monthly
                allowance. When it runs low, the assistant may switch to a lighter model, then to a small daily
                amount, until the next month (counted in UTC). The allowance is for your own personal use: no
                automated or bulk use, reselling, sharing your account, or attempts to get around the limits. We may
                change the allowance, the models offered and the limits, and the built-in AI may be paused at times,
                for example when a daily service-wide limit is reached. AI answers can be wrong; check them before
                relying on them, and section 5 applies to them.
              </li>
              <li>
                <strong className="text-white">Pro badge.</strong> The badge shows only that an account has an active
                Saker Pro subscription. It is not identity verification, and it does not mean that Saker endorses
                the account or its content.
              </li>
              <li>
                <strong className="text-white">When Saker Pro ends.</strong> Your data is not deleted. The Pro
                features and allowances stop applying, so, for example, you may not be able to add photos beyond the
                free storage allowance.
              </li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              5. Health and Fitness Disclaimer
            </h2>
            <p>
              Saker provides tools for logging, planning, organizing, and sharing fitness and
              nutrition information. It is not medical advice, diagnosis, or treatment, and it is
              not a substitute for qualified professional guidance. You are responsible for your own
              training, nutrition, and health decisions.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              6. User Content and Acceptable Use
            </h2>
            <p>
              You retain rights to content you create and submit, but you give us permission to
              host, store, process, reproduce, and display that content as needed to operate,
              secure, and improve the Services.
            </p>
            <p>You may not:</p>
            <ul className="list-disc list-inside space-y-2 ml-4">
              <li>Use the Services for unlawful, abusive, harassing, hateful, fraudulent, or infringing activity.</li>
              <li>Upload or share content you do not have the right to use, including someone else&apos;s private information or intellectual property.</li>
              <li>Post malware, attempt unauthorized access, scrape the service at scale, interfere with normal operation, or bypass rate limits or security controls.</li>
              <li>Impersonate another person, misrepresent your identity, or submit false reports or abusive moderation complaints.</li>
            </ul>
            <p>
              Saker has no tolerance for objectionable content or abusive users. Content that is
              sexually explicit, violent, hateful, harassing or threatening is not allowed, and
              neither is bullying, threatening or otherwise abusing other people.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              7. Reporting, Moderation, and Enforcement
            </h2>
            <p>
              We may review reports, investigate misuse, hide or remove content, restrict sharing
              features, suspend accounts, or take other reasonable action when needed to protect
              users, comply with law, or enforce these Terms. We may preserve moderation notes,
              report history, and related audit records for safety and compliance purposes.
            </p>
            <p>
              You can report a post from its menu and mute or block its author. Muted and blocked
              accounts are listed in Settings &gt; Privacy. We aim to act on every report within 24
              hours. When content breaks these Terms, we remove it and suspend or remove the account
              of the person who posted it.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              8. Intellectual Property
            </h2>
            <p>
              The Services, including our software, branding, site content, and related materials,
              are owned by Saker LLC or its licensors and are protected by applicable law. These
              Terms do not transfer ownership of our intellectual property to you.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              9. Privacy
            </h2>
            <p>
              Your use of the Services is also governed by our Privacy Policy, which describes how
              we collect, use, and share information.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              10. Availability and Changes
            </h2>
            <p>
              We may update, suspend, or discontinue any part of the Services at any time. We do not
              guarantee uninterrupted availability, permanent storage, or that every feature will be
              available on every platform or device.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              11. Disclaimer of Warranties
            </h2>
            <p>
              THE SERVICES ARE PROVIDED &quot;AS IS&quot; AND &quot;AS AVAILABLE&quot; WITHOUT WARRANTIES OF
              ANY KIND, EXPRESS OR IMPLIED, INCLUDING WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
              PARTICULAR PURPOSE, NON-INFRINGEMENT, OR THAT THE SERVICES WILL BE ERROR-FREE,
              SECURE, OR UNINTERRUPTED.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              12. Limitation of Liability
            </h2>
            <p>
              TO THE MAXIMUM EXTENT PERMITTED BY LAW, SAKER LLC WILL NOT BE LIABLE FOR ANY
              INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY, OR PUNITIVE DAMAGES, OR FOR
              ANY LOSS OF DATA, PROFITS, GOODWILL, OR BUSINESS INTERRUPTION ARISING OUT OF OR
              RELATED TO YOUR USE OF THE SERVICES.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              13. Suspension, Termination, and Account Deletion Requests
            </h2>
            <p>
              You may stop using the Services at any time. We may suspend or terminate access if you
              violate these Terms, create risk for users or the platform, or if we need to protect
              the service or comply with law.
            </p>
            <p>
              Signed-in users can request account deletion at{' '}
              <Link href="/delete-account" className="text-primary hover:underline">
                /delete-account
              </Link>
              . Public deletion details are available at{' '}
              <Link href="/account-deletion" className="text-primary hover:underline">
                /account-deletion
              </Link>
              . If you cannot access your account, contact{' '}
              <a href="mailto:support@saker.fit" className="text-primary hover:underline">
                support@saker.fit
              </a>{' '}
              from the email address on your account so we can help verify ownership.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              14. Changes to These Terms
            </h2>
            <p>
              We may update these Terms from time to time. If we do, we will post the revised
              version here and your continued use of the Services after the update takes effect will
              mean you accept the revised Terms.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-xl font-bold text-white uppercase tracking-wide">
              15. Contact
            </h2>
            <p>
              For any questions regarding these Terms of Service, please contact us at{' '}
              <a href="mailto:support@saker.fit" className="text-primary hover:underline">
                support@saker.fit
              </a>
            </p>
          </section>

          <section className="mt-12 p-6 bg-surface-dark rounded-lg border border-border-dark">
            <p className="text-center text-sm font-mono text-slate-400">
              Canonical public terms for Saker mobile, web, and cloud-backed services.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
};

export default TermsOfService;
