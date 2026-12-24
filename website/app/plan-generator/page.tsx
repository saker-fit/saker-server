import { permanentRedirect } from "next/navigation";

/** An old address for the Builder. */
export default function PlanGeneratorPage() {
  permanentRedirect("/builder");
}
