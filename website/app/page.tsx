import AppBenefits from "@/components/AppBenefits";
import BuilderSpotlight from "@/components/BuilderSpotlight";
import Ecosystem from "@/components/Ecosystem";
import FinalCTA from "@/components/FinalCTA";
import FreeVsPro from "@/components/FreeVsPro";
import Footer from "@/components/Footer";
import Hero from "@/components/Hero";
import FreeTools from "@/components/FreeTools";
import Showcase from "@/components/Showcase";
import { getSiteUrl } from "@/lib/site-url";
import { publicPageMetadata } from "@/lib/seo/page-metadata";
import JsonLd from "@/components/JsonLd";
import SiteHeader from "@/components/SiteHeader";

export const metadata = publicPageMetadata({
  path: "/",
  title: "Saker: Free Workout Log, Food Diary and Training Planner",
  description: "Log lifting, food, runs and races in one free app, with plans you can build on the web. No ads and no limits on tracking.",
  fullTitle: true,
});

export default function HomePage() {
  return (
    <div className="relative flex min-h-screen w-full flex-col overflow-x-hidden bg-background-dark font-display text-white antialiased selection:bg-primary selection:text-white">
      <SiteHeader />
      <main className="flex-1">
        <Hero />
        <AppBenefits />
        <BuilderSpotlight />
        <Ecosystem />
        <FreeVsPro />
        <Showcase />
        <FreeTools />
        <FinalCTA />
      </main>
      <Footer />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            { "@type": "WebSite", name: "Saker", alternateName: "Saker Fit", url: getSiteUrl() },
            {
              "@type": "Organization",
              name: "Saker",
              legalName: "Saker LLC",
              url: getSiteUrl(),
              logo: `${getSiteUrl()}/media/saker-logo-300.png`,
              email: "support@saker.fit",
            },
          ],
        }}
      />
    </div>
  );
}
