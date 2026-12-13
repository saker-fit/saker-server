import { notFound } from "next/navigation";

import { getBlogPost } from "@/blog/blogData";
import BlogPostPage from "@/site-pages/BlogPostPage";
import type { Metadata } from "next";
import { getSiteUrl } from "@/lib/site-url";
import { SITE_OPEN_GRAPH_IMAGE } from "@/lib/site-preview-image";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const post = getBlogPost(slug);
  if (!post) return { title: "Article not found", robots: { index: false } };
  const url = `${getSiteUrl()}/blog/${post.slug}`;
  return { title: post.title, description: post.subtitle, alternates: { canonical: url },
    openGraph: { type: "article", title: post.title, description: post.subtitle, url, publishedTime: post.date, images: [SITE_OPEN_GRAPH_IMAGE] },
    twitter: { card: "summary", title: post.title, description: post.subtitle } };
}

export default async function BlogPostRoute({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = getBlogPost(slug);
  if (!post) {
    notFound();
  }

  return <BlogPostPage slug={slug} />;
}
