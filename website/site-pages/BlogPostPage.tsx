import React from 'react';
import Link from 'next/link';
import { ArrowLeft, Calendar, Clock, Tag } from 'lucide-react';
import SiteHeader from '../components/SiteHeader';
import Footer from '../components/Footer';
import { getBlogPost, getBlogPosts } from '../blog/blogData';

const BlogPostPage: React.FC<{ slug: string }> = ({ slug }) => {
    const post = getBlogPost(slug);

    if (!post) return null;

    const otherPosts = getBlogPosts().filter((p) => p.slug !== slug).slice(0, 2);

    return (
        <>
            <SiteHeader />
            <main className="flex-1">
                {/* Article Header */}
                <section className="relative overflow-hidden border-b border-border-dark">
                    <svg className="absolute inset-0 h-full w-full opacity-[0.06]" aria-hidden="true" preserveAspectRatio="none">
                        <defs><radialGradient id={`post-gradient-${post.slug}`} cx="30%" cy="50%" r="70%">
                            <stop stopColor={post.heroGradient[0]} /><stop offset="1" stopColor={post.heroGradient[0]} stopOpacity="0" />
                        </radialGradient></defs>
                        <rect width="100%" height="100%" fill={`url(#post-gradient-${post.slug})`} />
                    </svg>
                    <div className="relative mx-auto max-w-3xl px-4 py-16 sm:px-6 lg:px-8">
                        <Link
                            href="/blog"
                            className="inline-flex items-center gap-2 text-sm text-slate-400 hover:text-primary transition-colors mb-8"
                        >
                            <ArrowLeft size={16} />
                            All Posts
                        </Link>

                        {/* Tags */}
                        <div className="mb-4 flex flex-wrap gap-2">
                            {post.tags.map((tag) => (
                                <span
                                    key={tag}
                                    className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[11px] font-mono uppercase tracking-wider text-slate-400"
                                >
                                    {tag}
                                </span>
                            ))}
                        </div>

                        <h1 className="font-headline text-3xl sm:text-4xl lg:text-5xl font-bold uppercase tracking-tight text-white mb-4">
                            {post.title}
                        </h1>
                        <p className="text-lg text-slate-400 leading-relaxed mb-6">
                            {post.subtitle}
                        </p>

                        {/* Meta */}
                        <div className="flex items-center gap-4 text-sm text-slate-500">
                            <span className="flex items-center gap-1.5">
                                <Calendar size={14} />
                                {new Date(post.date).toLocaleDateString('en-US', {
                                    month: 'long',
                                    day: 'numeric',
                                    year: 'numeric',
                                })}
                            </span>
                            <span className="flex items-center gap-1.5">
                                <Clock size={14} />
                                {post.readTime} read
                            </span>
                        </div>
                    </div>
                </section>

                {/* Article Body */}
                <article className="mx-auto max-w-3xl px-4 py-16 sm:px-6 lg:px-8">
                    <div className="space-y-12">
                        {post.content.map((section, i) => (
                            <section key={i}>
                                <h2 className="text-2xl font-bold text-white mb-4">
                                    {section.heading}
                                </h2>
                                <div className="space-y-4">
                                    {section.body.map((paragraph, j) => (
                                        <p
                                            key={j}
                                            className="text-base leading-relaxed text-slate-300"
                                        >
                                            {paragraph}
                                        </p>
                                    ))}
                                </div>
                            </section>
                        ))}
                    </div>

                    {/* ── Read More ─────────────────────────────────────── */}
                    {otherPosts.length > 0 && (
                        <section className="mt-20 pt-12 border-t border-border-dark">
                            <h3 className="text-lg font-bold uppercase tracking-wider text-white mb-6">
                                More from the Blog
                            </h3>
                            <div className="grid gap-6 sm:grid-cols-2">
                                {otherPosts.map((p) => (
                                    <Link
                                        key={p.slug}
                                        href={`/blog/${p.slug}`}
                                        className="group rounded-xl border border-border-dark bg-surface-dark/50 p-5 transition-all hover:border-primary/40 hover:-translate-y-0.5"
                                    >
                                        <div className="flex flex-wrap gap-2 mb-2">
                                            {p.tags.slice(0, 2).map((t) => (
                                                <span
                                                    key={t}
                                                    className="text-[10px] font-mono uppercase tracking-wider text-slate-500"
                                                >
                                                    {t}
                                                </span>
                                            ))}
                                        </div>
                                        <h4 className="text-base font-bold text-white mb-1 group-hover:text-primary transition-colors">
                                            {p.title}
                                        </h4>
                                        <p className="text-sm text-slate-400 line-clamp-2">
                                            {p.subtitle}
                                        </p>
                                    </Link>
                                ))}
                            </div>
                        </section>
                    )}
                </article>
            </main>
            <Footer />
        </>
    );
};

export default BlogPostPage;
