function normalizeWhitespace(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export function escapeXml(input: string) {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function cleanBadgeText(value: string | null | undefined) {
  if (!value) return "";
  return normalizeWhitespace(value);
}

export function truncateText(value: string | null | undefined, maxCharacters: number) {
  const normalized = cleanBadgeText(value);
  if (!normalized) return "";
  if (normalized.length <= maxCharacters) return normalized;
  return `${normalized.slice(0, Math.max(1, maxCharacters - 1)).trimEnd()}…`;
}

function widthUnitsForCharacter(character: string) {
  if (character === " ") return 0.34;
  if ("ilIjt|!.,:'`".includes(character)) return 0.28;
  if ("fr()[]{}".includes(character)) return 0.38;
  if ("MW@%#&".includes(character)) return 0.92;
  if ("wm".includes(character)) return 0.82;
  if ("-_=/+".includes(character)) return 0.42;
  if (/\d/.test(character)) return 0.58;
  if (/[A-Z]/.test(character)) return 0.64;
  if (/[a-z]/.test(character)) return 0.56;
  return 0.6;
}

export function estimateTextWidth(
  value: string | null | undefined,
  fontSize: number,
  letterSpacing = 0,
) {
  const normalized = cleanBadgeText(value);
  if (!normalized) return 0;

  let units = 0;
  for (let index = 0; index < normalized.length; index += 1) {
    units += widthUnitsForCharacter(normalized[index]);
  }

  if (normalized.length > 1) {
    units += ((normalized.length - 1) * letterSpacing) / Math.max(fontSize, 1);
  }

  return units * fontSize;
}

export function fitTextToWidth(params: {
  value: string | null | undefined;
  maxWidth: number;
  fontSize: number;
  letterSpacing?: number;
}) {
  const normalized = cleanBadgeText(params.value);
  if (!normalized) return "";

  const letterSpacing = params.letterSpacing ?? 0;
  if (estimateTextWidth(normalized, params.fontSize, letterSpacing) <= params.maxWidth) {
    return normalized;
  }

  for (let length = normalized.length - 1; length > 0; length -= 1) {
    const candidate = `${normalized.slice(0, length).trimEnd()}…`;
    if (estimateTextWidth(candidate, params.fontSize, letterSpacing) <= params.maxWidth) {
      return candidate;
    }
  }

  return "…";
}

export function fitTextAcrossSizes(params: {
  value: string | null | undefined;
  maxWidth: number;
  fontSizes: number[];
  letterSpacing?: number;
}) {
  const normalized = cleanBadgeText(params.value);
  const letterSpacing = params.letterSpacing ?? 0;

  if (!normalized) {
    return {
      text: "",
      fontSize: params.fontSizes.at(-1) ?? 16,
    };
  }

  for (const fontSize of params.fontSizes) {
    if (estimateTextWidth(normalized, fontSize, letterSpacing) <= params.maxWidth) {
      return {
        text: normalized,
        fontSize,
      };
    }
  }

  const fontSize = params.fontSizes.at(-1) ?? 16;
  return {
    text: fitTextToWidth({
      value: normalized,
      maxWidth: params.maxWidth,
      fontSize,
      letterSpacing,
    }),
    fontSize,
  };
}

export function wrapTextToLines(params: {
  value: string | null | undefined;
  maxWidth: number;
  fontSize: number;
  maxLines: number;
  letterSpacing?: number;
}) {
  const normalized = cleanBadgeText(params.value);
  const letterSpacing = params.letterSpacing ?? 0;

  if (!normalized) {
    return {
      lines: [] as string[],
      wasTruncated: false,
    };
  }

  const remainingTokens = normalized.split(" ");
  const lines: string[] = [];

  while (remainingTokens.length > 0 && lines.length < params.maxLines) {
    let line = "";

    while (remainingTokens.length > 0) {
      const nextToken = remainingTokens[0];
      const candidate = line ? `${line} ${nextToken}` : nextToken;

      if (
        !line ||
        estimateTextWidth(candidate, params.fontSize, letterSpacing) <= params.maxWidth
      ) {
        line = candidate;
        remainingTokens.shift();
        continue;
      }

      break;
    }

    if (!line) {
      const token = remainingTokens.shift() ?? "";
      line =
        lines.length === params.maxLines - 1
          ? fitTextToWidth({
              value: token,
              maxWidth: params.maxWidth,
              fontSize: params.fontSize,
              letterSpacing,
            })
          : token;
    }

    if (lines.length === params.maxLines - 1 && remainingTokens.length > 0) {
      const finalLine = fitTextToWidth({
        value: [line, ...remainingTokens].join(" "),
        maxWidth: params.maxWidth,
        fontSize: params.fontSize,
        letterSpacing,
      });

      lines.push(finalLine);
      remainingTokens.length = 0;
      return {
        lines,
        wasTruncated: true,
      };
    }

    lines.push(line);
  }

  return {
    lines,
    wasTruncated: remainingTokens.length > 0,
  };
}

export function fitWrappedTextAcrossSizes(params: {
  value: string | null | undefined;
  maxWidth: number;
  fontSizes: number[];
  maxLines: number;
  letterSpacing?: number;
}) {
  const normalized = cleanBadgeText(params.value);
  const letterSpacing = params.letterSpacing ?? 0;

  if (!normalized) {
    return {
      lines: [] as string[],
      fontSize: params.fontSizes.at(-1) ?? 16,
      wasTruncated: false,
    };
  }

  for (const fontSize of params.fontSizes) {
    const wrapped = wrapTextToLines({
      value: normalized,
      maxWidth: params.maxWidth,
      fontSize,
      maxLines: params.maxLines,
      letterSpacing,
    });

    if (!wrapped.wasTruncated) {
      return {
        lines: wrapped.lines,
        fontSize,
        wasTruncated: false,
      };
    }
  }

  const fontSize = params.fontSizes.at(-1) ?? 16;
  const wrapped = wrapTextToLines({
    value: normalized,
    maxWidth: params.maxWidth,
    fontSize,
    maxLines: params.maxLines,
    letterSpacing,
  });

  return {
    lines: wrapped.lines,
    fontSize,
    wasTruncated: wrapped.wasTruncated,
  };
}
