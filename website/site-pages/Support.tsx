import React from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

export const SUPPORT_EMAIL = 'support@saker.fit';

const linkClass = 'text-primary hover:underline';

const Section: React.FC<{ title: string; id?: string; children: React.ReactNode }> = ({ title, id, children }) => (
  <section id={id} className="space-y-4">
    <h2 className="text-xl font-bold text-white uppercase tracking-wide">{title}</h2>
    {children}
  </section>
);

const Question: React.FC<{ question: string; children: React.ReactNode }> = ({ question, children }) => (
  <div className="space-y-2">
    <h3 className="text-base font-semibold text-white">{question}</h3>
    {children}
  </div>
);

const Support: React.FC = () => {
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
          Support
        </h1>

        <div className="prose prose-invert prose-slate max-w-none space-y-8 text-slate-300">
          <Section title="Contact Us">
            <p>
              For help with the Saker app or saker.fit, email{' '}
              <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>{SUPPORT_EMAIL}</a>. Write from your
              account&apos;s email address if your question is about your account, and tell us your phone model and
              app version if something is not working. In the app,{' '}
              <strong className="text-white">Settings &gt; Support &gt; Send feedback</strong> opens an email to us
              with your app version filled in.
            </p>
            <p>You do not need to be signed in to read this page or to email us.</p>
          </Section>

          <Section title="Help Center">
            <p>
              Step-by-step guides for logging, importing, calorie targets, privacy and more are in the{' '}
              <Link href="/help" className={linkClass}>help center</Link>.
            </p>
          </Section>

          <Section title="Common Questions" id="faq">
            <Question question="I forgot my password. How do I reset it?">
              <p>
                In the app, tap <strong className="text-white">Forgot password?</strong> on the sign-in screen and
                enter your email. We email you a 6-digit code. Enter the code in the app, then choose a new password.
                On the website, use{' '}
                <Link href="/auth/reset-password?mode=request" className={linkClass}>Reset password</Link> and
                enter the code from the email. If no email arrives within a few minutes, check your spam folder.
              </p>
            </Question>

            <Question question="How do I delete my account?">
              <p>
                In the app, go to <strong className="text-white">Settings &gt; Account &gt; Delete Account</strong>.
                You will be asked to enter your password again. On the web, sign in and go to{' '}
                <Link href="/delete-account" className={linkClass}>saker.fit/delete-account</Link>. Deletion is
                permanent. The <Link href="/account-deletion" className={linkClass}>account deletion page</Link>{' '}
                explains what is deleted and what is kept. If you cannot sign in, email us from your account&apos;s
                email address and we will help after verifying it is you.
              </p>
            </Question>

            <Question question="How do I get a copy of my data?">
              <p>
                Sign in on saker.fit, open <strong className="text-white">Import &amp; export</strong> and choose{' '}
                <strong className="text-white">Download everything</strong> for a file of your training, food, body,
                settings and posts. For a complete copy, email{' '}
                <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>{SUPPORT_EMAIL}</a> from your
                account&apos;s email address. We verify the request and answer within 45 days. You can also see and edit
                your data in the app and on saker.fit at any time.
              </p>
            </Question>

            <Question question="How do I turn off crash reports?">
              <p>
                In the app, go to <strong className="text-white">Settings &gt; Privacy</strong> and turn off{' '}
                <strong className="text-white">Send crash reports</strong>. The{' '}
                <Link href="/privacy-policy" className={linkClass}>privacy policy</Link> describes what a crash report
                contains.
              </p>
            </Question>
          </Section>

          <Section title="Policies">
            <ul className="list-disc list-inside space-y-2 ml-4">
              <li>
                <Link href="/privacy-policy" className={linkClass}>Privacy Policy</Link>
              </li>
              <li>
                <Link href="/account-deletion" className={linkClass}>Account Deletion</Link>
              </li>
              <li>
                <Link href="/refund-policy" className={linkClass}>Refund Policy</Link>
              </li>
              <li>
                <Link href="/terms-of-service" className={linkClass}>Terms of Service</Link>
              </li>
            </ul>
          </Section>
        </div>
      </div>
    </div>
  );
};

export default Support;
