import HelpSearch from "@/components/help/HelpSearch";
import PublicPage from "@/components/public/PublicPage";
import { RichText } from "@/components/help/RichText";
import { HELP_ARTICLES, HELP_CATEGORIES, helpPlainText } from "@/lib/help/articles";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

export const metadata = publicPageMetadata({
  path: "/help",
  title: "Help Center",
  description: "How to log workouts and food, import your history, connect a watch, change your privacy and use your own server with Saker.",
});

export default function HelpPage() {
  const entries = HELP_ARTICLES.map((article) => ({
    slug: article.slug,
    category: article.category,
    title: article.title,
    summary: article.summary,
    text: helpPlainText(article),
  }));
  return (
    <PublicPage title="Help Center" path="/help">
      <HelpSearch entries={entries} categories={HELP_CATEGORIES} />
      <p className="mt-12 border-t border-border-dark pt-6 text-slate-300">
        <RichText>{"Still stuck? [Contact support](/support), or use **Settings > Support > Send feedback** in the app."}</RichText>
      </p>
    </PublicPage>
  );
}
