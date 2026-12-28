import Link from "next/link";
import { Fragment } from "react";

import type { HelpBlock } from "@/lib/help/articles";

/** Text with **bold** and [links](/help). */
export function RichText({ children }: { children: string }) {
  return children.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/).map((part, index) => {
    const bold = /^\*\*([^*]+)\*\*$/.exec(part);
    if (bold) return <strong key={index} className="font-semibold text-white">{bold[1]}</strong>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    if (link) {
      return <Link key={index} href={link[2]} className="font-medium text-white underline underline-offset-4 hover:text-primary">{link[1]}</Link>;
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}

export function HelpBlocks({ blocks }: { blocks: HelpBlock[] }) {
  return (
    <div className="space-y-4 text-base leading-7 text-slate-300">
      {blocks.map((block, index) => {
        if (block.type === "text") return <p key={index}><RichText>{block.text}</RichText></p>;
        const items = block.items.map((item) => <li key={item} className="pl-1"><RichText>{item}</RichText></li>);
        return block.type === "steps"
          ? <ol key={index} className="list-decimal space-y-3 pl-6 marker:font-semibold marker:text-white">{items}</ol>
          : <ul key={index} className="list-disc space-y-2 pl-6 marker:text-slate-500">{items}</ul>;
      })}
    </div>
  );
}
