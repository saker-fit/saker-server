import { Fragment, type ReactNode } from "react";

/**
 * A deliberately small Markdown renderer for model replies: paragraphs,
 * headings, bullet/numbered lists, fenced code, simple tables, **bold**,
 * *italic*, `code` and https links. It only ever builds React elements from
 * text (never raw HTML), so model output cannot inject markup or scripts.
 */

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "code"; text: string }
  | { kind: "table"; header: string[]; rows: string[][] };

const LIST_ITEM = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function splitRow(line: string) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```/.test(lines[index])) code.push(lines[index++]);
      index += 1;
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      index += 1;
      continue;
    }
    if (line.includes("|") && index + 1 < lines.length && TABLE_DIVIDER.test(lines[index + 1])) {
      const header = splitRow(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index].includes("|") && lines[index].trim()) rows.push(splitRow(lines[index++]));
      blocks.push({ kind: "table", header, rows });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const ordered = item[1] !== undefined;
      const items: string[] = [];
      while (index < lines.length) {
        const next = LIST_ITEM.exec(lines[index]);
        if (next && (next[1] !== undefined) === ordered) {
          items.push(next[2]);
          index += 1;
        } else if (lines[index].trim() && /^\s{2,}\S/.test(lines[index]) && items.length) {
          items[items.length - 1] += " " + lines[index].trim();
          index += 1;
        } else break;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^\s*```/.test(lines[index]) &&
      !/^#{1,4}\s/.test(lines[index]) &&
      !LIST_ITEM.test(lines[index])
    )
      paragraph.push(lines[index++]);
    blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
  }
  return blocks;
}

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\*(?=\S)[^*\n]*?\S\*)|(\[[^\]\n]+\]\(https:\/\/[^)\s]+\))/g;

/**
 * The site a link opens, or null when it is no valid address. A reply can
 * repeat text that other people wrote, so its label may not be honest.
 */
function linkHost(href: string) {
  try {
    return new URL(href).host;
  } catch {
    return null;
  }
}

export function renderInline(text: string, keyPrefix = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  INLINE.lastIndex = 0;
  while ((match = INLINE.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    const key = keyPrefix + "-" + match.index;
    if (match[1]) out.push(<code key={key} className="rounded bg-black/40 px-1 py-0.5 font-mono text-[0.85em] text-blue-100">{token.slice(1, -1)}</code>);
    else if (match[2] || match[3]) out.push(<strong key={key} className="font-semibold text-white">{token.slice(2, -2)}</strong>);
    else if (match[4]) out.push(<em key={key}>{token.slice(1, -1)}</em>);
    else if (match[5]) {
      const label = token.slice(1, token.indexOf("]("));
      const href = token.slice(token.indexOf("](") + 2, -1);
      const host = linkHost(href);
      if (host === null) out.push(token);
      else
        out.push(
          <a key={key} href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-blue-300 underline underline-offset-2 hover:text-blue-200">
            {label}
            {host === "saker.fit" ? null : <span className="break-all"> ({host})</span>}
          </a>,
        );
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function withLineBreaks(text: string, keyPrefix: string) {
  return text.split("\n").map((line, index, all) => (
    <Fragment key={keyPrefix + "-l" + index}>
      {renderInline(line, keyPrefix + "-" + index)}
      {index < all.length - 1 ? <br /> : null}
    </Fragment>
  ));
}

export default function Markdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <div className="space-y-3 break-words">
      {blocks.map((block, index) => {
        const key = "b" + index;
        if (block.kind === "heading") {
          const className = block.level <= 2 ? "text-base font-semibold text-white" : "text-sm font-semibold text-white";
          return <p key={key} role="heading" aria-level={Math.min(block.level + 2, 6)} className={className}>{renderInline(block.text, key)}</p>;
        }
        if (block.kind === "code")
          return (
            <pre key={key} className="overflow-x-auto rounded-md border border-white/10 bg-black/40 p-3 font-mono text-xs leading-5 text-zinc-200">
              <code>{block.text}</code>
            </pre>
          );
        if (block.kind === "list") {
          const List = block.ordered ? "ol" : "ul";
          return (
            <List key={key} className={(block.ordered ? "list-decimal" : "list-disc") + " space-y-1 pl-5 marker:text-zinc-500"}>
              {block.items.map((item, itemIndex) => (
                <li key={key + "-" + itemIndex}>{renderInline(item, key + "-" + itemIndex)}</li>
              ))}
            </List>
          );
        }
        if (block.kind === "table")
          return (
            <div key={key} className="overflow-x-auto rounded-md border border-white/10">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-white/[0.04] text-zinc-300">
                  <tr>
                    {block.header.map((cell, cellIndex) => (
                      <th key={cellIndex} scope="col" className="border-b border-white/10 px-3 py-2 font-semibold">
                        {renderInline(cell, key + "-h" + cellIndex)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className="border-t border-white/5">
                      {row.map((cell, cellIndex) => (
                        <td key={cellIndex} className="px-3 py-2 align-top text-zinc-200">
                          {renderInline(cell, key + "-" + rowIndex + "-" + cellIndex)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        return <p key={key}>{withLineBreaks(block.text, key)}</p>;
      })}
    </div>
  );
}
