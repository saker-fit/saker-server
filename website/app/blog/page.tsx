import { publicPageMetadata } from "@/lib/seo/page-metadata";
import BlogPage from "@/site-pages/BlogPage";

export const metadata = publicPageMetadata({
  path: "/blog",
  title: "Blog",
  description: "How Saker works and why: training plans, lifting and running together, food tracking, and keeping your own data.",
});

export default function BlogRoute() {
  return <BlogPage />;
}
