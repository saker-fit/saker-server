"use client";

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Bot, Download, Upload, Sparkles, ShieldCheck, Smartphone, BrainCircuit } from 'lucide-react';

type Tab = 'mobile' | 'builder';

const HowItWorks: React.FC = () => {
  const [activeTab, setActiveTab] = useState<Tab>('mobile');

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

        <h1 className="font-headline text-4xl font-bold uppercase tracking-tight text-white mb-4">
          How to use Saker
        </h1>
        <p className="text-slate-400 mb-12">
          Saker has two parts: the app and the web builder. Select one below to see how to get started.
        </p>

        {/* Tab Navigation */}
        <div className="flex flex-col sm:flex-row gap-2 sm:gap-4 mb-12 overflow-x-auto pb-2 scrollbar-none">
          <button
            onClick={() => setActiveTab('mobile')}
            className={`flex items-center gap-3 px-6 py-4 rounded-lg font-bold tracking-wide transition-all whitespace-nowrap ${activeTab === 'mobile'
              ? 'bg-primary text-white shadow-[0_0_20px_rgba(59,130,246,0.3)] ring-1 ring-primary/50'
              : 'bg-surface-dark text-slate-400 hover:bg-surface-light border border-border-dark'
              }`}
          >
            <Smartphone size={20} className={activeTab === 'mobile' ? 'text-white' : 'text-primary/70'} />
            Mobile App
          </button>

          <button
            onClick={() => setActiveTab('builder')}
            className={`flex items-center gap-3 px-6 py-4 rounded-lg font-bold tracking-wide transition-all whitespace-nowrap ${activeTab === 'builder'
              ? 'bg-primary text-white shadow-[0_0_20px_rgba(59,130,246,0.3)] ring-1 ring-primary/50'
              : 'bg-surface-dark text-slate-400 hover:bg-surface-light border border-border-dark'
              }`}
          >
            <BrainCircuit size={20} className={activeTab === 'builder' ? 'text-white' : 'text-primary/70'} />
            Web Builder
          </button>

        </div>

        {/* Tab Content */}
        <div className="space-y-12 min-h-[400px]">

          {/* Mobile App View */}
          {activeTab === 'mobile' && (
            <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
              <section className="space-y-6">
                <div className="flex items-center gap-4">
                  <div className="flex size-12 items-center justify-center rounded bg-primary/10 text-primary ring-1 ring-primary/20">
                    <Download size={24} />
                  </div>
                  <div>
                    <span className="text-xs font-mono text-primary uppercase tracking-wider">Step 1</span>
                    <h2 className="text-2xl font-bold text-white">Get the App</h2>
                  </div>
                </div>
                <div className="ml-16">
                  <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
                    <p className="text-slate-300">
                      The Saker app for iPhone and Android is your primary logging tool and data hub.{' '}
                      <Link href="/get-app" className="text-primary hover:underline">See where to get it</Link>.
                    </p>
                  </div>
                </div>
              </section>

              <section className="space-y-6 mt-12">
                <div className="flex items-center gap-4">
                  <div className="flex size-12 items-center justify-center rounded bg-primary/10 text-primary ring-1 ring-primary/20">
                    <Sparkles size={24} />
                  </div>
                  <div>
                    <span className="text-xs font-mono text-primary uppercase tracking-wider">Step 2</span>
                    <h2 className="text-2xl font-bold text-white">Connect Health Data</h2>
                  </div>
                </div>
                <div className="ml-16">
                  <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
                    <p className="text-slate-300 mb-2">
                      Enable sync with your device's native health platform to automatically pull in existing workouts:
                    </p>
                    <ul className="list-disc list-inside text-slate-400 space-y-1">
                      <li><span className="font-bold text-white">iOS:</span> Apple Health</li>
                      <li><span className="font-bold text-white">Android:</span> Google Health Connect</li>
                    </ul>
                  </div>
                </div>
              </section>

              <section className="space-y-6 mt-12">
                <div className="flex items-center gap-4">
                  <div className="flex size-12 items-center justify-center rounded bg-primary/10 text-primary ring-1 ring-primary/20">
                    <Upload size={24} />
                  </div>
                  <div>
                    <span className="text-xs font-mono text-primary uppercase tracking-wider">Step 3</span>
                    <h2 className="text-2xl font-bold text-white">Train & Log</h2>
                  </div>
                </div>
                <div className="ml-16">
                  <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
                    <p className="text-slate-300">
                      Sync plans directly from the Web Builder, hit start, and log your reps and sets. The app is purely focused on execution, with no clutter.
                    </p>
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* Web Builder View */}
          {activeTab === 'builder' && (
            <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
              <section className="space-y-6">
                <div className="flex items-center gap-4">
                  <div className="flex size-12 items-center justify-center rounded bg-primary/10 text-primary ring-1 ring-primary/20">
                    <BrainCircuit size={24} />
                  </div>
                  <div>
                    <span className="text-xs font-mono text-primary uppercase tracking-wider">Step 1</span>
                    <h2 className="text-2xl font-bold text-white">Open the Builder</h2>
                  </div>
                </div>
                <div className="ml-16">
                  <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
                    <p className="text-slate-300">
                      Click the "Builder" link in the top navigation to open the web-based canvas. No account required.
                    </p>
                  </div>
                </div>
              </section>

              <section className="space-y-6 mt-12">
                <div className="flex items-center gap-4">
                  <div className="flex size-12 items-center justify-center rounded bg-primary/10 text-primary ring-1 ring-primary/20">
                    <Sparkles size={24} />
                  </div>
                  <div>
                    <span className="text-xs font-mono text-primary uppercase tracking-wider">Step 2</span>
                    <h2 className="text-2xl font-bold text-white">Design or Generate</h2>
                  </div>
                </div>
                <div className="ml-16">
                  <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
                    <p className="text-slate-300">
                      Use the canvas to drag and drop sessions into a weekly schedule. Don't want to start from scratch? Generate a plan with AI and refine it manually.
                    </p>
                  </div>
                </div>
              </section>

              <section className="space-y-6 mt-12">
                <div className="flex items-center gap-4">
                  <div className="flex size-12 items-center justify-center rounded bg-primary/10 text-primary ring-1 ring-primary/20">
                    <Upload size={24} />
                  </div>
                  <div>
                    <span className="text-xs font-mono text-primary uppercase tracking-wider">Step 3</span>
                    <h2 className="text-2xl font-bold text-white">Export or Send</h2>
                  </div>
                </div>
                <div className="ml-16">
                  <div className="p-5 bg-surface-dark rounded-lg border border-border-dark space-y-4">
                    <p className="text-slate-300">
                      Once your plan is ready, you have two options:
                    </p>
                    <ul className="text-slate-400 space-y-3">
                      <li className="flex gap-2">
                        <Download size={20} className="text-primary/70 shrink-0" />
                        <span>Download it as a <span className="font-mono text-primary text-xs bg-primary/10 px-1 py-0.5 rounded">.saker</span> file to share or keep as a backup.</span>
                      </li>
                      <li className="flex gap-2">
                        <Smartphone size={20} className="text-primary/70 shrink-0" />
                        <span>Use "Send to Device" to securely beam it directly to your mobile app.</span>
                      </li>
                    </ul>
                  </div>
                </div>
              </section>
            </div>
          )}

        </div>

        {/* Connect AI: the public explanation the footer links to */}
        <section id="connect-ai" className="mt-20 scroll-mt-24 pt-12 border-t border-border-dark">
          <div className="flex items-center gap-4 mb-6">
            <div className="flex size-12 items-center justify-center rounded bg-primary/10 text-primary ring-1 ring-primary/20">
              <Bot size={24} />
            </div>
            <h2 className="text-2xl font-bold uppercase tracking-tight text-white">Connect your AI assistant</h2>
          </div>
          <div className="p-5 bg-surface-dark rounded-lg border border-border-dark space-y-4">
            <p className="text-slate-300">
              Connect AI lets ChatGPT, Claude, or a desktop or command-line assistant that speaks MCP read your Saker
              training data, so you can ask it to analyze your training or review your plan.
            </p>
            <ul className="text-slate-400 space-y-3">
              <li className="flex gap-2">
                <ShieldCheck size={20} className="text-primary/70 shrink-0" />
                <span>Read access is the default. You choose what the assistant may see when you connect it.</span>
              </li>
              <li className="flex gap-2">
                <ShieldCheck size={20} className="text-primary/70 shrink-0" />
                <span>An assistant can only propose changes. Each one opens a review page in Saker, and nothing is written until you approve it there.</span>
              </li>
              <li className="flex gap-2">
                <ShieldCheck size={20} className="text-primary/70 shrink-0" />
                <span>You can disconnect at any time. That blocks future access; it cannot remove what was already copied into your assistant.</span>
              </li>
            </ul>
            <p className="text-slate-400 text-sm">
              You need a Saker account. Read the{' '}
              <Link href="/privacy-policy" className="text-primary hover:underline">Privacy Policy</Link>{' '}
              before sharing training data with an assistant.
            </p>
            <Link
              href="/connect-ai"
              className="inline-flex h-10 items-center justify-center rounded border border-primary/30 bg-primary px-4 text-sm font-bold tracking-wide text-white transition-all hover:bg-blue-500"
            >
              Set up Connect AI
            </Link>
          </div>
        </section>

        {/* FAQ Section */}
        <section id="faq" className="mt-20 pt-12 border-t border-border-dark">
          <h2 className="text-2xl font-bold uppercase tracking-tight text-white mb-8">FAQ</h2>

          <div className="space-y-6">
            <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
              <h3 className="text-lg font-bold text-white mb-2">Does Saker require an internet connection?</h3>
              <p className="text-slate-400">
                The <span className="text-white font-medium">Mobile App</span> and <span className="text-white font-medium">Web Builder</span> require an internet connection to sync.
              </p>
            </div>

            <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
              <h3 className="text-lg font-bold text-white mb-2">Where is my data stored?</h3>
              <p className="text-slate-400">
                Your plans, workouts and logs are stored in your Saker account so your phone and the web stay in sync. You choose who sees your activity: only you, followers you approve, or everyone. Lift numbers, bodyweight, nutrition and sleep stay private unless you share them. The{' '}
                <Link href="/privacy-policy" className="text-primary hover:underline">Privacy Policy</Link>{' '}
                has the details, and you can{' '}
                <Link href="/account-deletion" className="text-primary hover:underline">delete your account</Link>{' '}
                at any time.
              </p>
            </div>

            <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
              <h3 className="text-lg font-bold text-white mb-2">What platforms are supported?</h3>
              <p className="text-slate-400">
                The mobile app is for iPhone and Android. The web builder works in any modern browser, including on tablets.
              </p>
            </div>

            <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
              <h3 className="text-lg font-bold text-white mb-2">Can I run my own Saker server?</h3>
              <p className="text-slate-400">
                Yes. Saker Cloud is the default, but anyone can run their own Saker server with the free{' '}
                <a href="https://github.com/saker-fit/saker-server" className="text-primary hover:underline" rel="noopener noreferrer" target="_blank">
                  Saker Community Server
                </a>
                . The <Link href="/self-host" className="text-primary hover:underline">self-hosting page</Link> explains how. In the app, tap <span className="text-white font-medium">Use my own server</span> on the sign-in screen. People on
                different servers can follow each other and join each other&apos;s clubs. Some features, such as the Garmin Connect
                link, work only on Saker Cloud.
              </p>
            </div>

            <div className="p-5 bg-surface-dark rounded-lg border border-border-dark">
              <h3 className="text-lg font-bold text-white mb-2">Need more help?</h3>
              <p className="text-slate-400">
                Contact us at{' '}
                <a href="mailto:support@saker.fit" className="text-primary hover:underline">
                  support@saker.fit
                </a>
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};

export default HowItWorks;
