import { resolveBadgePalette } from "./badgePalette.ts";
import {
  cleanBadgeText,
  escapeXml,
  estimateTextWidth,
  fitTextAcrossSizes,
  fitTextToWidth,
  fitWrappedTextAcrossSizes,
} from "./badgeText.ts";
import { renderBadgeLogo } from "./loadLogoSvg.ts";
import { buildEventBadgeInput } from "./resolveEventBadgeInput.ts";
import { resolveStateOutlineLayout, resolveStateOutlineSvg } from "./stateOutlines.ts";
import type { EventBadgeInput } from "./types.ts";

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>';
const BADGE_WIDTH = 1500;
const BADGE_HEIGHT = 600;
const CENTER_X = 420;
const CENTER_MAX_WIDTH = 606;
const SEPARATOR_X = 1086;
const RIGHT_X = 1410;
const RIGHT_MAX_WIDTH = 300;
const CONTENT_Y_OFFSET = 28;
const ATHLETE_PLACEHOLDER = "{{athleteName}}";
const RESULT_TIME_PLACEHOLDER = "{{resultTime}}";

function renderText(params: {
  text: string | null | undefined;
  x: number;
  y: number;
  anchor?: "start" | "end" | "middle";
  fill: string;
  fontSize: number;
  fontWeight?: number;
  letterSpacing?: number;
  opacity?: number;
  uppercase?: boolean;
  id?: string;
}) {
  const normalized = cleanBadgeText(params.text);
  if (!normalized) return "";

  const anchor = params.anchor ?? "start";
  const value = params.uppercase ? normalized.toUpperCase() : normalized;
  const fontWeight = params.fontWeight ?? 500;
  const letterSpacing = params.letterSpacing ?? 0;
  const opacity = params.opacity ?? 1;
  const id = params.id ? ` id="${params.id}"` : "";

  return `<text${id} x="${params.x}" y="${params.y}" text-anchor="${anchor}" fill="${params.fill}" fill-opacity="${opacity}" font-size="${params.fontSize}" font-weight="${fontWeight}" letter-spacing="${letterSpacing}" font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">${escapeXml(value)}</text>`;
}

function renderTitleLines(params: {
  lines: string[];
  x: number;
  startY: number;
  lineHeight: number;
  fill: string;
  fontSize: number;
}) {
  return params.lines
    .map((line, index) =>
      renderText({
        id: `badge-title-line-${index + 1}`,
        text: line,
        x: params.x,
        y: params.startY + index * params.lineHeight,
        fill: params.fill,
        fontSize: params.fontSize,
        fontWeight: 700,
        letterSpacing: -0.7,
      }),
    )
    .join("\n    ");
}

export function generateEventBadgeSvg(input: EventBadgeInput) {
  const badge = buildEventBadgeInput(input);
  // Admin/web renders emit a reusable template; downstream personalization can render in filled
  // mode with concrete athlete/result values.
  const isTemplate = badge.personalizationMode !== "filled";
  const palette = resolveBadgePalette(badge);
  const stateOutlineSvg = resolveStateOutlineSvg({
    stateCode: badge.stateCode,
    stateOutlineSvg: badge.stateOutlineSvg,
  });
  const stateOutlineLayout = resolveStateOutlineLayout({
    stateCode: badge.stateCode,
    stateOutlineSvg: badge.stateOutlineSvg,
  });
  const showDisclaimer =
    badge.variant === "external_dark" &&
    badge.showDisclaimer === true &&
    Boolean(cleanBadgeText(badge.footerDisclaimer));

  const title = fitWrappedTextAcrossSizes({
    value: badge.eventName,
    maxWidth: CENTER_MAX_WIDTH,
    fontSizes: [80, 76, 72, 68, 64, 60],
    maxLines: 2,
    letterSpacing: -0.7,
  });
  const subtitle = fitTextAcrossSizes({
    value: badge.subtitle,
    maxWidth: CENTER_MAX_WIDTH,
    fontSizes: [38, 36, 34, 32, 30],
    letterSpacing: 0.2,
  });
  const dateLabel = fitTextAcrossSizes({
    value: badge.dateLabel,
    maxWidth: 420,
    fontSizes: [42, 40, 38, 36],
    letterSpacing: 3.2,
  });
  const rightTopText = isTemplate ? ATHLETE_PLACEHOLDER : cleanBadgeText(badge.athleteName);
  const result = fitTextAcrossSizes({
    value: isTemplate ? RESULT_TIME_PLACEHOLDER : badge.resultLabel,
    maxWidth: RIGHT_MAX_WIDTH,
    fontSizes: isTemplate
      ? [80, 72, 64, 56, 48, 44, 40, 36]
      : [96, 90, 84, 78, 72, 66, 60, 56],
    letterSpacing: -1.1,
  });
  const rightTop = fitTextAcrossSizes({
    value: rightTopText,
    maxWidth: RIGHT_MAX_WIDTH,
    fontSizes: [38, 36, 34, 32, 30],
    letterSpacing: 0.45,
  });
  const disclaimer = showDisclaimer
    ? fitTextToWidth({
        value: badge.footerDisclaimer,
        maxWidth: 960,
        fontSize: 16,
        letterSpacing: 0.2,
      })
    : "";

  const titleLineHeight = Math.round(title.fontSize * 1.02);
  const titleStartY = title.lines.length > 1 ? 228 : 266;
  const titleLastY = titleStartY + Math.max(0, (title.lines.length - 1) * titleLineHeight);
  const subtitleY = titleLastY + 50;
  const accentY = subtitle.text ? subtitleY + 54 : titleLastY + 64;
  const accentWidth = Math.max(
    210,
    Math.min(
      360,
      Math.max(...title.lines.map((line) => estimateTextWidth(line, title.fontSize, -0.7))) * 0.44 +
        (subtitle.text ? 38 : 0),
    ),
  );
  const separatorBottomY = showDisclaimer ? 458 : 430;
  const rightTopY = title.lines.length > 1 ? 210 : 232;
  const resultY = rightTop.text ? rightTopY + 120 : (title.lines.length > 1 ? 296 : 320);
  const disclaimerRuleY = 492;

  return `${XML_DECLARATION}
<svg xmlns="http://www.w3.org/2000/svg" width="${BADGE_WIDTH}" height="${BADGE_HEIGHT}" viewBox="0 0 ${BADGE_WIDTH} ${BADGE_HEIGHT}" fill="none">
  <title>${escapeXml(`${badge.eventName} badge`)}</title>
  <desc>${escapeXml(`Saker ${badge.variant} event badge rendered as deterministic inline SVG`)}</desc>
  <rect x="18" y="18" width="1464" height="564" rx="34" fill="${palette.background}" stroke="${palette.border}" stroke-width="2" />
  <line x1="${SEPARATOR_X}" y1="${120 + CONTENT_Y_OFFSET}" x2="${SEPARATOR_X}" y2="${separatorBottomY + CONTENT_Y_OFFSET}" stroke="${palette.divider}" stroke-width="2" />

  <g id="badge-left-zone" transform="translate(0 ${CONTENT_Y_OFFSET})">
    ${
      stateOutlineSvg
        ? `<g id="badge-state-outline" transform="translate(${stateOutlineLayout.outlineTranslateX} ${stateOutlineLayout.outlineTranslateY}) scale(${stateOutlineLayout.outlineScale})" fill="none" stroke="${palette.stateOutline}" stroke-opacity="${stateOutlineLayout.opacity}" stroke-width="${stateOutlineLayout.strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${stateOutlineSvg}</g>`
        : ""
    }
    ${renderBadgeLogo({
      x: stateOutlineLayout.logoCenterX - stateOutlineLayout.logoSize / 2,
      y: stateOutlineLayout.logoCenterY - stateOutlineLayout.logoSize / 2,
      size: stateOutlineLayout.logoSize,
      variant: "white",
    })}
  </g>

  <g id="badge-center-zone" transform="translate(0 ${CONTENT_Y_OFFSET})">
    ${renderText({
      text: dateLabel.text,
      x: CENTER_X,
      y: 152,
      fill: palette.textTertiary,
      fontSize: dateLabel.fontSize,
      fontWeight: 700,
      letterSpacing: 3.2,
      uppercase: true,
      id: "badge-date-label",
    })}
    <g id="badge-title-block">
      ${renderTitleLines({
        lines: title.lines,
        x: CENTER_X,
        startY: titleStartY,
        lineHeight: titleLineHeight,
        fill: palette.textPrimary,
        fontSize: title.fontSize,
      })}
    </g>
    ${
      subtitle.text
        ? renderText({
            text: subtitle.text,
            x: CENTER_X,
            y: subtitleY,
            fill: palette.textSecondary,
            fontSize: subtitle.fontSize,
            fontWeight: 500,
            letterSpacing: 0.2,
            id: "badge-subtitle",
          })
        : ""
    }
    <line id="badge-accent-line" x1="${CENTER_X}" y1="${accentY}" x2="${CENTER_X + accentWidth}" y2="${accentY}" stroke="${palette.accent}" stroke-width="4" stroke-linecap="round" />
  </g>

  <g id="badge-right-zone" transform="translate(0 ${CONTENT_Y_OFFSET})">
    ${
      rightTop.text
        ? renderText({
            text: rightTop.text,
            x: RIGHT_X,
            y: rightTopY,
            anchor: "end",
            fill: palette.textSecondary,
            fontSize: rightTop.fontSize,
            fontWeight: 600,
            letterSpacing: 0.45,
            id: "badge-right-top",
          })
        : ""
    }
    ${renderText({
      text: result.text,
      x: RIGHT_X,
      y: resultY,
      anchor: "end",
      fill: palette.textPrimary,
      fontSize: result.fontSize,
      fontWeight: 700,
      letterSpacing: -1.1,
      id: "badge-result-label",
    })}
  </g>

  ${
    // External disclaimers stay opt-in so in-app/admin previews can remain clean while
    // export/share contexts can add the legal-safe non-affiliation footer.
    showDisclaimer
      ? `<g id="badge-disclaimer">
    <line x1="${CENTER_X}" y1="${disclaimerRuleY + CONTENT_Y_OFFSET}" x2="${RIGHT_X}" y2="${disclaimerRuleY + CONTENT_Y_OFFSET}" stroke="${palette.disclaimerRule}" stroke-width="1.5" />
    ${renderText({
      text: disclaimer,
      x: CENTER_X,
      y: 532 + CONTENT_Y_OFFSET,
      fill: palette.textTertiary,
      fontSize: 16,
      fontWeight: 500,
      letterSpacing: 0.2,
    })}
  </g>`
      : ""
  }
</svg>`;
}
