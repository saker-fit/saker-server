import AppBenefits from "@/components/AppBenefits";
import BuilderSpotlight from "@/components/BuilderSpotlight";
import Ecosystem from "@/components/Ecosystem";
import FinalCTA from "@/components/FinalCTA";
import FreeVsPro from "@/components/FreeVsPro";
import Footer from "@/components/Footer";
import Hero from "@/components/Hero";
import Showcase from "@/components/Showcase";
import SiteHeader from "@/components/SiteHeader";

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
        <FinalCTA />
      </main>
      <Footer />
    </div>
  );
}
