import { TriangleAlert } from "lucide-react";

import type { RedirectTrust } from "@/lib/connect-ai/redirect-trust";

/**
 * Who is asking. The registered name is chosen by whoever registered the
 * client, and Saker cannot verify it, so the text says where the answer goes
 * and when to refuse.
 */
export default function ConsentOrigin({
  family,
  clientName,
  host,
  returnsTo,
  trust,
}: {
  family: string;
  clientName: string;
  host: string;
  returnsTo: string;
  trust: RedirectTrust;
}) {
  if (trust === "local") {
    return (
      <p className="mt-4 text-sm leading-relaxed text-slate-400">
        Registered as “{clientName}”. After you choose, you go back to an app running on this computer.
        Saker cannot verify who made it, so continue only if you started it yourself just now.
      </p>
    );
  }
  return (
    <>
      <p className="mt-4 text-sm leading-relaxed text-slate-400">
        Registered as “{clientName}”. After you choose, you go back to{" "}
        <span className="text-slate-200">{host}</span>. Anyone can register a connector, and Saker cannot
        verify who made this one. Continue only if you added Saker to {family} yourself just now. If a link, a
        message or someone else’s tool sent you here, choose Deny.
      </p>
      {trust === "nonstandard" && (
        <div role="alert" className="mt-5 flex gap-3 rounded-xl border border-amber-400/40 bg-amber-400/10 p-4 text-sm leading-relaxed text-amber-100">
          <TriangleAlert className="mt-0.5 shrink-0" size={18} aria-hidden="true" />
          <p>
            This is not {family}’s standard connector. The answer goes to{" "}
            <span className="break-all font-medium">{returnsTo}</span>, the kind of address a custom GPT or
            another third-party tool uses. Saker has not reviewed it. Choose Deny unless you built it.
          </p>
        </div>
      )}
    </>
  );
}
