import { publicPageMetadata } from "@/lib/seo/page-metadata";
import HowItWorks from "@/site-pages/HowItWorks";

export const metadata = publicPageMetadata({
  path: "/start",
  title: "How to Use Saker",
  description: "Set up Saker: get the app, connect your health data, build a plan on the web, import your history, and connect ChatGPT or Claude.",
});

export default function StartPage() {
  return <HowItWorks />;
}
