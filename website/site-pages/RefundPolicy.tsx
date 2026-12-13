import React from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

const LAST_UPDATED = 'November 22, 2026';

const linkClass = 'text-primary hover:underline';

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="space-y-4">
    <h2 className="text-xl font-bold text-white uppercase tracking-wide">{title}</h2>
    {children}
  </section>
);

const RefundPolicy: React.FC = () => {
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
          Refund Policy
        </h1>

        <div className="prose prose-invert prose-slate max-w-none space-y-6 text-slate-300">
          <p className="text-sm text-slate-500 font-mono">
            Last Updated: {LAST_UPDATED}
          </p>

          <Section title="What you can pay for">
            <p>
              The Saker app and Saker on the web are free to use. The only thing we sell is Saker Pro, an optional
              subscription you buy in the iPhone app through the Apple App Store, in the Android app through Google
              Play when Saker is available there, or on saker.fit/pro. Nothing that is free today moves behind Saker
              Pro.
            </p>
          </Section>

          <Section title="Bought on saker.fit">
            <p>
              We take saker.fit payments ourselves (through RevenueCat and Stripe), so we handle those refunds. Email{' '}
              <a href="mailto:support@saker.fit" className={linkClass}>
                support@saker.fit
              </a>{' '}
              from the email address on your receipt. If you ask within 14 days of a charge, we refund that charge in
              full. After that, we refund a charge when you were charged by mistake, charged twice, or Saker Pro did
              not work for you. We answer within 5 business days, and the refund goes back to the card you paid with.
            </p>
          </Section>

          <Section title="Bought in the App Store or Google Play">
            <p>
              Apple or Google takes the payment for a Saker Pro subscription bought in the app, so a refund is
              requested from them and decided under their rules. We cannot issue a store refund ourselves.
            </p>
            <ul className="list-disc list-inside space-y-2 ml-4">
              <li>
                <strong className="text-white">App Store (iPhone and iPad):</strong> sign in at{' '}
                <a href="https://reportaproblem.apple.com" className={linkClass} rel="noopener noreferrer" target="_blank">
                  reportaproblem.apple.com
                </a>
                , choose the Saker Pro purchase, and request a refund. Apple&apos;s guide:{' '}
                <a href="https://support.apple.com/118223" className={linkClass} rel="noopener noreferrer" target="_blank">
                  Request a refund for apps or content that you bought from Apple
                </a>
                .
              </li>
              <li>
                <strong className="text-white">Google Play (Android):</strong> follow Google&apos;s{' '}
                <a
                  href="https://support.google.com/googleplay/answer/2479637"
                  className={linkClass}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Get refunds on Google Play purchases
                </a>
                . Google handles requests itself for a short time after a purchase. After that, Google may ask you to
                contact us. When it does, email us your Google Play order number (it starts with GPA.) and we will
                answer within 5 business days.
              </li>
            </ul>
            <p>
              If you were charged by mistake, charged twice, or Saker Pro did not work for you, email us as well. We
              will help you with the store&apos;s refund request.
            </p>
          </Section>

          <Section title="Cancelling">
            <p>
              Saker Pro renews automatically until you cancel it: at saker.fit/pro if you bought it there, or in your
              App Store or Google Play account settings (on the App Store, at least 24 hours before the period ends to
              avoid the next charge). Deleting the app or your Saker account does not cancel it. After you cancel,
              Saker Pro stays on until the end of the period you paid for. Cancelling does not by itself refund the
              current period; ask as described above.
            </p>
          </Section>

          <Section title="Free trials">
            <p>
              If you start a 7-day free trial, you are not charged as long as you cancel before it ends (on the App
              Store, at least 24 hours before). Otherwise the subscription starts and you are charged for the first
              period.
            </p>
          </Section>

          <Section title="If this changes">
            <p>
              If we change how refunds work, or start selling anything else, we will update this page before the
              change applies to any charge. The full subscription terms are in our{' '}
              <Link href="/terms-of-service" className={linkClass}>
                Terms of Service
              </Link>
              .
            </p>
          </Section>

          <Section title="Contact Us">
            <p>
              If you have any questions, please contact us at{' '}
              <a href="mailto:support@saker.fit" className={linkClass}>
                support@saker.fit
              </a>
            </p>
          </Section>
        </div>
      </div>
    </div>
  );
};

export default RefundPolicy;
