import React from 'react';
import Link from 'next/link';
import { ArrowLeft, Calendar, Clock, Tag } from 'lucide-react';
import SiteHeader from '../components/SiteHeader';
import Footer from '../components/Footer';
import { getBlogPosts } from '../blog/blogData';

const BlogPage: React.FC = () => {
    const posts = getBlogPosts();

    return (
        <>
            <SiteHeader />
            <main className="flex-1">
                {/* Hero */}
                <section className="relative overflow-hidden border-b border-border-dark">
                    <div className="absolute inset-0 bg-gradient-to-br from-primary/8 via-transparent to-transparent" />
                    <div className="relative mx-auto max-w-5xl px-4 py-20 sm:px-6 lg:px-8 text-center">
                        <div className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/5 px-4 py-1.5 text-xs font-mono uppercase tracking-widest text-primary mb-6">
                            Training Intelligence
                        </div>
                        <h1 className="font-headline text-4xl sm:text-5xl lg:text-6xl font-bold uppercase tracking-tight text-white mb-4">
                            The Saker Blog
                        </h1>
                        <p className="mx-auto max-w-2xl text-lg text-slate-400">
                            How we think about training, data, and building tools for athletes who care about the numbers.
                        </p>
                    </div>
                </section>

                {/* Posts Grid */}
                <section className="mx-auto max-w-5xl px-4 py-16 sm:px-6 lg:px-8">
                    <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
                        {posts.map((post) => (
                            <Link
                                key={post.slug}
                                href={`/blog/${post.slug}`}
                                className="group relative flex flex-col rounded-xl border border-border-dark bg-surface-dark/50 overflow-hidden transition-all duration-300 hover:border-primary/40 hover:shadow-[0_0_30px_rgba(60,131,246,0.08)] hover:-translate-y-1"
                            >
                                {/* Gradient Bar */}
                                <svg className="h-1.5 w-full transition-all duration-300 group-hover:h-2" aria-hidden="true" preserveAspectRatio="none">
                                    <defs><linearGradient id={`blog-gradient-${post.slug}`}>
                                        <stop stopColor={post.heroGradient[0]} /><stop offset="1" stopColor={post.heroGradient[1]} />
                                    </linearGradient></defs>
                                    <rect width="100%" height="100%" fill={`url(#blog-gradient-${post.slug})`} />
                                </svg>

                                <div className="flex flex-1 flex-col p-6">
                                    {/* Tags */}
                                    <div className="mb-3 flex flex-wrap gap-2">
                                        {post.tags.map((tag) => (
                                            <span
                                                key={tag}
                                                className="rounded-full bg-white/5 px-2.5 py-0.5 text-[10px] font-mono uppercase tracking-wider text-slate-400"
                                            >
                                                {tag}
                                            </span>
                                        ))}
                                    </div>

                                    {/* Title / Subtitle */}
                                    <h2 className="text-lg font-bold text-white mb-2 group-hover:text-primary transition-colors">
                                        {post.title}
                                    </h2>
                                    <p className="text-sm text-slate-400 leading-relaxed mb-4 flex-1">
                                        {post.subtitle}
                                    </p>

                                    {/* Meta Row */}
                                    <div className="flex items-center justify-between border-t border-border-dark pt-4 text-xs text-slate-500">
                                        <div className="flex items-center gap-3">
                                            <span className="flex items-center gap-1">
                                                <Calendar size={12} />
                                                {new Date(post.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                                            </span>
                                            <span className="flex items-center gap-1">
                                                <Clock size={12} />
                                                {post.readTime}
                                            </span>
                                        </div>

                                    </div>
                                </div>
                            </Link>
                        ))}
                    </div>
                </section>
            </main>
            <Footer />
        </>
    );
};

export default BlogPage;
