import React from 'react';
import { parseHttpsUrl } from '../lib/security/url.ts';

type GuidanceTextPart =
    | { type: 'text'; text: string }
    | { type: 'link'; text: string; href: string };

function splitTrailingPunctuation(value: string): { urlText: string; trailing: string } {
    let urlText = value;
    let trailing = '';

    while (/[.,!?;:)]+$/.test(urlText)) {
        trailing = urlText.slice(-1) + trailing;
        urlText = urlText.slice(0, -1);
    }

    return { urlText, trailing };
}

function pushBareUrlParts(parts: GuidanceTextPart[], text: string) {
    const urlPattern = /https:\/\/[^\s<>\]]+/g;
    let cursor = 0;
    let match: RegExpExecArray | null;

    while ((match = urlPattern.exec(text)) !== null) {
        const rawUrl = match[0];
        if (match.index > cursor) {
            parts.push({ type: 'text', text: text.slice(cursor, match.index) });
        }

        const { urlText, trailing } = splitTrailingPunctuation(rawUrl);
        const parsedUrl = parseHttpsUrl(urlText);
        if (parsedUrl) {
            parts.push({ type: 'link', text: urlText, href: parsedUrl.toString() });
        } else {
            parts.push({ type: 'text', text: rawUrl });
        }

        if (trailing) {
            parts.push({ type: 'text', text: trailing });
        }
        cursor = match.index + rawUrl.length;
    }

    if (cursor < text.length) {
        parts.push({ type: 'text', text: text.slice(cursor) });
    }
}

export function parseGuidanceText(text: string): GuidanceTextPart[] {
    const parts: GuidanceTextPart[] = [];
    const markdownLinkPattern = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
    let cursor = 0;
    let match: RegExpExecArray | null;

    while ((match = markdownLinkPattern.exec(text)) !== null) {
        if (match.index > cursor) {
            pushBareUrlParts(parts, text.slice(cursor, match.index));
        }

        const label = match[1].trim();
        const parsedUrl = parseHttpsUrl(match[2]);
        if (label && parsedUrl) {
            parts.push({ type: 'link', text: label, href: parsedUrl.toString() });
        } else {
            parts.push({ type: 'text', text: match[0] });
        }
        cursor = match.index + match[0].length;
    }

    if (cursor < text.length) {
        pushBareUrlParts(parts, text.slice(cursor));
    }

    return parts;
}

export const GuidanceText: React.FC<{ text: string }> = ({ text }) => {
    const parts = parseGuidanceText(text);

    return (
        <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-builder-text-secondary">
            {parts.map((part, index) => (
                part.type === 'link' ? (
                    <a
                        key={`${part.href}:${index}`}
                        href={part.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-builder-accent underline underline-offset-4 hover:text-builder-accent-hover"
                    >
                        {part.text}
                    </a>
                ) : (
                    <React.Fragment key={`${index}:${part.text}`}>{part.text}</React.Fragment>
                )
            ))}
        </div>
    );
};
