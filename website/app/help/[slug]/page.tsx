import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { HelpBlocks } from "@/components/help/RichText";
import PublicPage from "@/components/public/PublicPage";
import { HELP_ARTICLES, findHelpArticle, helpPath } from "@/lib/help/articles";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const article = findHelpArticle((await params).slug);
  if (!article) return { title: "Help article not found", robots: { index: false } };
  return publicPageMetadata({ path: helpPath(article.slug), title: article.title, description: article.summary });
}

export default async function HelpArticlePage({ params }: Props) {
  const article = findHelpArticle((await params).slug);
  if (!article) notFound();
  const related = HELP_ARTICLES.filter((item) => item.category === article.category && item.slug !== article.slug);
  return (
    <PublicPage title={article.title} intro={article.summary} path={helpPath(article.slug)} crumbs={[{ label: "Help Center", href: "/help" }]} narrow>
      <div className="space-y-10">
        {article.sections.map((section, index) => (
          <section key={index}>
            {section.heading ? <h2 className="mb-3 text-xl font-semibold text-white">{section.heading}</h2> : null}
            <HelpBlocks blocks={section.blocks} />
          </section>
        ))}
      </div>
      <aside className="mt-14 border-t border-border-dark pt-6">
        <h2 className="text-base font-semibold text-white">More help</h2>
        <ul className="mt-3 space-y-2 text-slate-300">
          {related.map((item) => (
            <li key={item.slug}><Link href={helpPath(item.slug)} className="underline underline-offset-4 hover:text-white">{item.title}</Link></li>
          ))}
          <li><Link href="/support" className="underline underline-offset-4 hover:text-white">Contact support</Link></li>
        </ul>
      </aside>
    </PublicPage>
  );
}
