function isPrefix(sportKey: string, prefixes: string[]) {
  return prefixes.some((prefix) => sportKey.startsWith(prefix));
}

function hasAnyToken(input: string, tokens: string[]) {
  return tokens.some((token) => input.includes(token));
}

function variant(seed: number, mod: number) {
  if (mod <= 0) return 0;
  const safe = Number.isFinite(seed) ? Math.abs(Math.trunc(seed)) : 0;
  return safe % mod;
}

export function renderSportIcon(sportKeyRaw: string, color: string, variantSeed = 0) {
  const sportKey = sportKeyRaw.toLowerCase();
  const stroke = `stroke="${color}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"`;
  const softFill = `${color}22`;

  if (isPrefix(sportKey, ["run", "running", "trail", "road_run"])) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<path ${stroke} d="M14 76 C32 58, 44 58, 60 72 C74 84, 86 82, 94 72" />
<path ${stroke} d="M20 64 L34 50 L48 56 L64 42" />
<circle cx="34" cy="40" r="6" fill="${color}" opacity="0.86" />
<path ${stroke} d="M62 42 L74 48 L86 40" />`;
    }
    if (v === 2) {
      return `<path ${stroke} d="M18 80 L40 66 L58 72 L82 56" />
<path ${stroke} d="M28 62 C34 52, 44 50, 52 58" />
<path ${stroke} d="M18 52 C28 44, 40 44, 52 52" />
<circle cx="26" cy="42" r="5.5" fill="${color}" opacity="0.9" />`;
    }
    return `<path ${stroke} d="M14 72 L38 56 L56 62 L86 46" />
<path ${stroke} d="M20 82 L48 76 L72 84" />
<path ${stroke} d="M22 48 C30 39, 42 38, 52 46" />
<circle cx="36" cy="33" r="6" fill="${color}" opacity="0.88" />`;
  }

  if (isPrefix(sportKey, ["tri", "triathlon"])) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<path ${stroke} d="M10 74 C22 64, 34 64, 46 74 C58 84, 70 84, 82 74" />
<path ${stroke} d="M14 56 L34 56 L48 44 L66 56 L86 56" />
<circle cx="32" cy="38" r="6.5" fill="none" ${stroke} />
<circle cx="66" cy="38" r="6.5" fill="none" ${stroke} />`;
    }
    if (v === 2) {
      return `<polygon points="50,20 80,66 20,66" fill="${softFill}" ${stroke} />
<circle cx="50" cy="38" r="5.5" fill="${color}" opacity="0.84" />
<path ${stroke} d="M28 76 C38 68, 46 68, 56 76 C66 84, 74 84, 84 76" />`;
    }
    return `<path ${stroke} d="M10 68 C22 60, 34 60, 46 68 C58 76, 70 76, 82 68" />
<circle cx="30" cy="44" r="7.5" fill="none" ${stroke} />
<circle cx="67" cy="44" r="7.5" fill="none" ${stroke} />
<path ${stroke} d="M38 44 L49 30 L62 44" />
<path ${stroke} d="M52 26 L60 20" />`;
  }

  if (isPrefix(sportKey, ["cycle", "cycling", "bike"])) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<circle cx="28" cy="68" r="13" fill="none" ${stroke} />
<circle cx="72" cy="68" r="13" fill="none" ${stroke} />
<path ${stroke} d="M28 68 L44 46 L54 68 L40 68" />
<path ${stroke} d="M44 46 H66" />
<path ${stroke} d="M54 68 L68 52 M48 46 L56 36" />`;
    }
    if (v === 2) {
      return `<circle cx="50" cy="56" r="19" fill="none" ${stroke} />
<circle cx="50" cy="56" r="8" fill="none" ${stroke} />
<path ${stroke} d="M50 37 V75 M31 56 H69 M37 43 L63 69 M63 43 L37 69" />`;
    }
    return `<circle cx="30" cy="66" r="14" fill="none" ${stroke} />
<circle cx="70" cy="66" r="14" fill="none" ${stroke} />
<path ${stroke} d="M30 66 L45 48 L58 66 L44 66" />
<path ${stroke} d="M45 48 L63 48" />
<path ${stroke} d="M58 66 L68 52" />`;
  }

  if (isPrefix(sportKey, ["swim", "swimming"])) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<path ${stroke} d="M8 66 C20 56, 32 56, 44 66 C56 76, 68 76, 80 66 C88 60, 92 60, 98 66" />
<path ${stroke} d="M10 52 C24 42, 36 42, 50 52 C64 62, 76 62, 90 52" />
<path ${stroke} d="M34 34 C40 28, 50 28, 56 34" />
<circle cx="40" cy="34" r="4.5" fill="${color}" opacity="0.86" />`;
    }
    if (v === 2) {
      return `<path ${stroke} d="M8 60 C18 50, 30 50, 40 60 C50 70, 62 70, 72 60 C82 50, 92 50, 98 60" />
<path ${stroke} d="M8 76 C18 66, 30 66, 40 76 C50 86, 62 86, 72 76 C82 66, 92 66, 98 76" />
<path ${stroke} d="M28 42 L72 42" />
<path ${stroke} d="M40 30 L60 30" />`;
    }
    return `<path ${stroke} d="M8 52 C20 42, 32 42, 44 52 C56 62, 68 62, 80 52 C88 46, 92 46, 98 52" />
<path ${stroke} d="M4 68 C16 58, 28 58, 40 68 C52 78, 64 78, 76 68 C86 60, 92 60, 98 68" />
<path ${stroke} d="M24 40 C30 34, 40 34, 46 40" />`;
  }

  if (sportKey.includes("obstacle")) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<path ${stroke} d="M12 78 L28 54 L42 70 L58 48 L74 68 L90 50" />
<path ${stroke} d="M16 86 H86" />
<path ${stroke} d="M28 40 H72 M34 32 H66" />`;
    }
    if (v === 2) {
      return `<rect x="24" y="50" width="52" height="22" rx="5" fill="${softFill}" ${stroke} />
<path ${stroke} d="M16 76 H84" />
<path ${stroke} d="M26 44 L40 30 L54 44 L68 30 L82 44" />`;
    }
    return `<path ${stroke} d="M10 74 L28 52 L42 68 L58 46 L74 68 L90 54" />
<path ${stroke} d="M16 82 H84" />
<rect x="28" y="34" width="44" height="10" rx="4" fill="${softFill}" ${stroke} />`;
  }

  if (sportKey.includes("hyrox")) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<polygon points="50,18 80,34 80,66 50,82 20,66 20,34" fill="${softFill}" ${stroke} />
<path ${stroke} d="M32 60 L44 44 L56 60 L68 44" />
<path ${stroke} d="M32 70 H68" />`;
    }
    if (v === 2) {
      return `<path ${stroke} d="M22 36 H78 V74 H22 Z" />
<path ${stroke} d="M22 55 H78" />
<path ${stroke} d="M40 36 V74 M60 36 V74" />`;
    }
    return `<polygon points="50,16 78,32 78,64 50,80 22,64 22,32" fill="${softFill}" ${stroke} />
<path ${stroke} d="M35 58 L48 38 L60 58" />
<path ${stroke} d="M30 68 H70" />`;
  }

  if (sportKey.includes("crossfit")) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<path ${stroke} d="M20 62 H80" />
<path ${stroke} d="M20 62 L12 52 M80 62 L88 52" />
<rect x="36" y="32" width="28" height="24" rx="6" fill="${softFill}" ${stroke} />
<path ${stroke} d="M42 44 H58 M50 36 V52" />`;
    }
    if (v === 2) {
      return `<rect x="24" y="30" width="52" height="42" rx="8" fill="${softFill}" ${stroke} />
<path ${stroke} d="M24 52 H76 M40 30 V72 M60 30 V72" />
<circle cx="50" cy="52" r="4.5" fill="${color}" opacity="0.84" />`;
    }
    return `<path ${stroke} d="M24 64 H76" />
<path ${stroke} d="M24 64 L16 52 M76 64 L84 52" />
<rect x="38" y="30" width="24" height="24" rx="6" fill="${softFill}" ${stroke} />
<path ${stroke} d="M44 42 H56 M50 36 V48" />`;
  }

  if (
    hasAnyToken(sportKey, [
      "powerlifting",
      "power_lifting",
      "bench",
      "deadlift",
      "squat",
      "barbell",
    ])
  ) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<rect x="12" y="48" width="10" height="20" rx="2" fill="${softFill}" ${stroke} />
<rect x="78" y="48" width="10" height="20" rx="2" fill="${softFill}" ${stroke} />
<rect x="24" y="54" width="52" height="8" rx="3" fill="none" ${stroke} />
<path ${stroke} d="M36 40 H64" />`;
    }
    if (v === 2) {
      return `<rect x="10" y="50" width="12" height="16" rx="2" fill="${softFill}" ${stroke} />
<rect x="78" y="50" width="12" height="16" rx="2" fill="${softFill}" ${stroke} />
<rect x="24" y="56" width="52" height="6" rx="2" fill="none" ${stroke} />
<path ${stroke} d="M32 42 L50 28 L68 42" />`;
    }
    return `<rect x="12" y="46" width="10" height="24" rx="2" fill="${softFill}" ${stroke} />
<rect x="78" y="46" width="10" height="24" rx="2" fill="${softFill}" ${stroke} />
<rect x="24" y="52" width="52" height="12" rx="4" fill="none" ${stroke} />
<path ${stroke} d="M38 40 L50 28 L62 40" />`;
  }

  if (sportKey.includes("weightlifting")) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<rect x="14" y="50" width="8" height="18" rx="2" fill="${softFill}" ${stroke} />
<rect x="78" y="50" width="8" height="18" rx="2" fill="${softFill}" ${stroke} />
<rect x="24" y="56" width="52" height="6" rx="2" fill="none" ${stroke} />
<path ${stroke} d="M34 40 L50 24 L66 40" />`;
    }
    if (v === 2) {
      return `<circle cx="24" cy="58" r="8" fill="none" ${stroke} />
<circle cx="76" cy="58" r="8" fill="none" ${stroke} />
<path ${stroke} d="M32 58 H68" />
<path ${stroke} d="M42 42 H58" />`;
    }
    return `<rect x="14" y="48" width="8" height="20" rx="2" fill="${softFill}" ${stroke} />
<rect x="78" y="48" width="8" height="20" rx="2" fill="${softFill}" ${stroke} />
<rect x="24" y="54" width="52" height="8" rx="3" fill="none" ${stroke} />
<path ${stroke} d="M30 38 L50 20 L70 38" />`;
  }

  if (sportKey.includes("strongman") || isPrefix(sportKey, ["strength", "power", "weight"])) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<rect x="20" y="46" width="12" height="22" rx="3" fill="${softFill}" ${stroke} />
<rect x="68" y="46" width="12" height="22" rx="3" fill="${softFill}" ${stroke} />
<rect x="34" y="52" width="32" height="10" rx="4" fill="none" ${stroke} />
<path ${stroke} d="M44 38 H56" />`;
    }
    if (v === 2) {
      return `<path ${stroke} d="M18 64 H82" />
<path ${stroke} d="M24 64 V42 H36 V64 M64 64 V42 H76 V64" />
<circle cx="50" cy="36" r="5" fill="${color}" opacity="0.86" />`;
    }
    return `<rect x="18" y="44" width="14" height="24" rx="3" fill="${softFill}" ${stroke} />
<rect x="68" y="44" width="14" height="24" rx="3" fill="${softFill}" ${stroke} />
<rect x="34" y="50" width="32" height="12" rx="4" fill="none" ${stroke} />
<circle cx="28" cy="36" r="4" fill="${color}" opacity="0.9" />
<circle cx="72" cy="36" r="4" fill="${color}" opacity="0.9" />`;
  }

  if (isPrefix(sportKey, ["ruck", "hike"])) {
    const v = variant(variantSeed, 3);
    if (v === 1) {
      return `<rect x="30" y="28" width="40" height="48" rx="8" fill="${softFill}" ${stroke} />
<path ${stroke} d="M38 30 C38 18, 62 18, 62 30" />
<path ${stroke} d="M38 52 H62 M44 62 H56" />`;
    }
    if (v === 2) {
      return `<rect x="28" y="30" width="44" height="46" rx="8" fill="${softFill}" ${stroke} />
<path ${stroke} d="M34 30 L34 76 M66 30 L66 76" />
<path ${stroke} d="M42 24 H58" />`;
    }
    return `<rect x="28" y="26" width="44" height="50" rx="8" fill="${softFill}" ${stroke} />
<path ${stroke} d="M38 28 C38 16, 62 16, 62 28" />
<path ${stroke} d="M40 48 H60" />`;
  }

  return `<circle cx="50" cy="50" r="20" fill="${softFill}" ${stroke} />
<path ${stroke} fill="none" d="M50 28 L54 46 L72 50 L54 54 L50 72 L46 54 L28 50 L46 46 Z" />`;
}
