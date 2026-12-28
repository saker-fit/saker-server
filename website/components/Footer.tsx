import "server-only";

import React from 'react';
import Link from 'next/link';
import { CALCULATORS, calculatorPath } from '@/lib/calculators/catalog';
import { getBuilderUrl } from '@/lib/site-url';

const Footer: React.FC = () => {
  const year = new Date().getFullYear();
  const builderUrl = getBuilderUrl();

  return (
    <footer className="border-t border-border-dark bg-background-dark py-12">
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        {/* Link columns */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8 mb-10">

          {/* Column 1: Product */}
          <div>
            <h3 className="text-sm font-bold uppercase tracking-wider text-white mb-4">Product</h3>
            <ul className="space-y-3 text-sm text-slate-400">
              <li>
                <Link href="/#app" className="hover:text-slate-300 transition-colors">
                  App
                </Link>
              </li>
              <li>
                <a href={builderUrl} className="hover:text-slate-300 transition-colors">
                  Builder
                </a>
              </li>
              <li>
                <Link href="/#features" className="hover:text-slate-300 transition-colors">
                  Features
                </Link>
              </li>
              <li>
                <Link href="/#get-started" className="hover:text-slate-300 transition-colors">
                  Get Started
                </Link>
              </li>
              <li>
                <Link href="/blog" className="hover:text-slate-300 transition-colors">
                  Blog
                </Link>
              </li>
              <li>
                <Link href="/start#connect-ai" className="hover:text-slate-300 transition-colors">
                  Connect AI
                </Link>
              </li>
              <li>
                <Link href="/self-host" className="hover:text-slate-300 transition-colors">
                  Run Your Own Server
                </Link>
              </li>
              <li>
                <Link href="/changelog" className="hover:text-slate-300 transition-colors">
                  Changelog
                </Link>
              </li>
            </ul>
          </div>

          {/* Column 2: Free tools */}
          <div>
            <h3 className="text-sm font-bold uppercase tracking-wider text-white mb-4">Free Tools</h3>
            <ul className="space-y-3 text-sm text-slate-400">
              {CALCULATORS.map((item) => (
                <li key={item.slug}>
                  <Link href={calculatorPath(item.slug)} className="hover:text-slate-300 transition-colors">
                    {item.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Column 3: Support */}
          <div>
            <h3 className="text-sm font-bold uppercase tracking-wider text-white mb-4">Support</h3>
            <ul className="space-y-3 text-sm text-slate-400">
              <li>
                <Link href="/help" className="hover:text-slate-300 transition-colors">
                  Help Center
                </Link>
              </li>
              <li>
                <Link href="/support" className="hover:text-slate-300 transition-colors">
                  Help &amp; Support
                </Link>
              </li>
              <li>
                <Link href="/start" className="hover:text-slate-300 transition-colors">
                  Setup Guide
                </Link>
              </li>
              <li>
                <Link href="/start#faq" className="hover:text-slate-300 transition-colors">
                  FAQ
                </Link>
              </li>
              <li>
                <a
                  href="mailto:support@saker.fit"
                  className="hover:text-slate-300 transition-colors"
                >
                  support@saker.fit
                </a>
              </li>
            </ul>
          </div>

          {/* Column 4: Legal */}
          <div>
            <h3 className="text-sm font-bold uppercase tracking-wider text-white mb-4">Legal</h3>
            <ul className="space-y-3 text-sm text-slate-400">
              <li>
                <Link href="/privacy-policy" className="hover:text-slate-300 transition-colors">
                  Privacy Policy
                </Link>
              </li>
              <li>
                <Link href="/terms-of-service" className="hover:text-slate-300 transition-colors">
                  Terms of Service
                </Link>
              </li>
              <li>
                <Link href="/account-deletion" className="hover:text-slate-300 transition-colors">
                  Account Deletion
                </Link>
              </li>
              <li>
                <Link href="/refund-policy" className="hover:text-slate-300 transition-colors">
                  Refund Policy
                </Link>
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="border-t border-border-dark pt-8 text-center text-[10px] sm:text-xs text-slate-600">
          <p className="tracking-widest font-semibold uppercase">© {year} SAKER LLC. ALL RIGHTS RESERVED.</p>        </div>
      </div>
    </footer>
  );
};

export default Footer;
