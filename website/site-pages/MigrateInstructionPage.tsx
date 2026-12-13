import React from 'react';
import Link from 'next/link';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import ResponsiveImage from '@/components/ResponsiveImage';

interface MigrateInstructionPageProps {
    title: string;
    subtitle: string;
    accentColor: string; // tailwind color class prefix e.g. "orange", "purple", "emerald"
    icon: React.ReactNode;
    fileFormat: string; // ".csv" or ".xlsx"
    children: React.ReactNode;
}

const MigrateInstructionPage: React.FC<MigrateInstructionPageProps> = ({
    title,
    subtitle,
    accentColor,
    icon,
    fileFormat,
    children,
}) => {
    return (
        <div className="min-h-screen bg-builder-bg font-builder text-builder-text">
            {/* ── Navbar ─────────────────────────────────────────────── */}
            <header className="sticky top-0 z-50 flex items-center justify-between px-6 py-3 border-b border-builder-border bg-builder-bg/80 backdrop-blur-xl">
                <div className="flex items-center gap-4">
                    <Link href="/" className="flex items-center gap-3 select-none group">
                        <ResponsiveImage src="/media/web_icon_nobg.png" width={48} height={48} alt="Saker Logo" className="w-12 h-12 object-contain" />
                        <span className="text-builder-text font-builder font-semibold text-lg tracking-tight">Saker</span>
                    </Link>
                    <Link href="/migrate" className="hidden sm:flex items-center gap-1.5 text-sm text-builder-muted hover:text-builder-text transition-colors">
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Back to Migrate</span>
                    </Link>
                </div>

                <div className="flex items-center gap-3">
                    <Link href="/builder" className="text-sm text-builder-muted hover:text-builder-text transition-colors">
                        Saker Builder
                    </Link>
                </div>
            </header>

            {/* ── Main Content ───────────────────────────────────────── */}
            <main className="mx-auto max-w-3xl px-4 sm:px-6 py-12 sm:py-20">
                {/* Breadcrumb */}
                <nav className="flex items-center gap-2 text-xs text-builder-muted mb-8">
                    <Link href="/migrate" className="hover:text-builder-text transition-colors">Migrate</Link>
                    <ChevronRight className="w-3 h-3" />
                    <span className="text-builder-text">{title}</span>
                </nav>

                {/* Hero */}
                <div className="text-center mb-12">
                    <div className="mx-auto mb-5 w-16 h-16 rounded-2xl bg-builder-surface flex items-center justify-center">
                        {icon}
                    </div>
                    <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-builder-text mb-3">
                        Export from {title}
                    </h1>
                    <p className="text-builder-muted text-sm sm:text-base max-w-lg mx-auto">
                        {subtitle}
                    </p>
                    <div className="mt-4 inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-builder-border bg-builder-surface/50 text-xs font-medium text-builder-muted">
                        <span>File format:</span>
                        <span className={`text-${accentColor}-400 font-semibold`}>{fileFormat}</span>
                    </div>
                </div>

                {/* Steps */}
                <div className="space-y-6">
                    {children}
                </div>

                {/* CTA */}
                <div className="mt-16 text-center">
                    <p className="text-builder-muted text-sm mb-4">
                        Once you have your {fileFormat} file, head back and drop it in.
                    </p>
                    <Link
                        href="/migrate"
                        className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-builder-accent hover:bg-builder-accent/90 text-white font-semibold text-sm transition-all shadow-lg shadow-builder-accent/20"
                    >
                        Go to Import Page
                        <ChevronRight className="w-4 h-4" />
                    </Link>
                </div>
            </main>
        </div>
    );
};

/* ── Reusable Step component ─────────────────────────────────── */

export const Step: React.FC<{
    number: number;
    title: string;
    children: React.ReactNode;
}> = ({ number, title, children }) => (
    <div className="flex gap-4 sm:gap-6">
        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-builder-accent/20 flex items-center justify-center text-builder-accent font-bold text-sm">
            {number}
        </div>
        <div className="flex-1 pt-0.5">
            <h3 className="text-base font-semibold text-builder-text mb-2">{title}</h3>
            <div className="text-sm text-builder-muted leading-relaxed space-y-2">
                {children}
            </div>
        </div>
    </div>
);

/* ── Reusable Tip component ──────────────────────────────────── */

export const Tip: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div className="mt-2 flex gap-2 rounded-lg border border-builder-border bg-builder-surface/40 px-4 py-3 text-xs text-builder-muted">
        <span className="text-builder-accent font-semibold shrink-0">TIP</span>
        <span>{children}</span>
    </div>
);

export default MigrateInstructionPage;
