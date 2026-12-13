import "server-only";

import Header from "@/components/Header";
import { proOnSale } from "@/lib/pro/checkout";

/** The public header, with the Pro item only while Saker Pro is on sale. */
export default function SiteHeader() {
  return <Header showPro={proOnSale()} />;
}
