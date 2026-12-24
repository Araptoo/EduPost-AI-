/**
 * Deterministic Phase 4 QA & Hygiene Gate + Level Routing + Worked-Example Sub-Strand Numbering
 * Shared cleanly between server workers, `.docx` exporter, and preflight linter.
 */

export interface QaGateResult {
  cleanedHtml: string;
  warnings: string[];
  removedFluffMatches: string[];
  unrenderedTags: string[];
  spacingFixesCount: number;
  currencyFixesCount: number;
  openerFixesCount: number;
  spellingFixesCount?: number;
}

export interface FluffRatioReport {
  totalWords: number;
  fluffMatches: string[];
  fluffDensityRatio: number;
  passed: boolean;
}

const KNOWN_DOTTED_ABBR = new Set([
  "e.g",
  "i.e",
  "etc",
  "vs",
  "dr",
  "mr",
  "mrs",
  "ms",
  "prof",
  "ltd",
  "co",
  "inc",
  "plc",
  "st",
  "fig",
  "no",
  "vol",
  "p",
  "pp",
  "ksh",
  "sh",
  "k.c.s.e",
  "k.c.p.e",
  "k.i.c.d",
  "k.n.e.c",
]);

/**
 * Strips Curriculum Design administrative boilerplate while detecting any leaked administrative terms
 * inside generated lesson HTML.
 */
export const CURRICULUM_BOILERPLATE_TERMS: RegExp[] = [
  /\bNational\s+Goals\s+of\s+Education\b/gi,
  /\bEssence\s+Statement\b/gi,
  /\bGeneral\s+Learning\s+Outcomes\b/gi,
  /\bPertinent\s+and\s+Contemporary\s+Issues\b/gi,
  /\bCore\s+Competencies\s+to\s+be\s+Developed\b/gi,
  /\bAssessment\s+Rubrics?\b/gi,
  /\bExceeds?\s+Expectations\b/gi,
  /\bMeets?\s+Expectations\b/gi,
  /\bApproaches?\s+Expectations\b/gi,
  /\bBelow\s+Expectations\b/gi,
  /\btalking\s+walls?\b/gi,
  /\blearning\s+corners?\b/gi,
  /\bparental\s+empowerment\s+and\s+engagement\b/gi,
  /\bdrama\s+festivals?\b/gi,
  /\bCommunity\s+Service\s+Learning\b/gi,
];

/**
 * Normalizes plain-text boundary spacing (e.g., inside `parseInlineHtml` or raw HTML strings).
 * Preserves decimals (3.5, 3.0.1), URLs, and standard abbreviations.
 */
export function fixTextBoundarySpacing(text: string): { text: string; fixes: number } {
  let out = String(text || "");
  let fixes = 0;

  // Fix colon immediately glued to word/number after known instructional labels
  const labelColonRegex =
    /\b(Answer|Final Answer|Given|Known|Given\s*\/\s*Known|Step-by-Step Solution|Solution|Key Points?|Common Pitfalls?|Note|Summary|Hint|Formula|Rule):([A-Za-z0-9(\[])/g;
  out = out.replace(labelColonRegex, (_m, label, nextCh) => {
    fixes++;
    return `${label}: ${nextCh}`;
  });

  // Fix lowercase sentence ending immediately followed by Capitalized word (no space after period)
  // Protect domain names (.co.ke, .ac.ke, .org, .com, .net, .edu, .ke, .gov) and decimals
  out = out.replace(
    /\b([a-z]{3,})\.([A-Z][a-z]{2,})\b/g,
    (full, left: string, right: string) => {
      const lowLeft = left.toLowerCase();
      if (KNOWN_DOTTED_ABBR.has(lowLeft)) return full;
      if (/^(co|ac|org|com|net|edu|gov|www|http|https)$/i.test(right)) return full;
      fixes++;
      return `${left}. ${right}`;
    }
  );

  // Fix question mark or closing parenthesis glued directly to Capitalized next word (e.g. `company?Answer`)
  out = out.replace(/\?([A-Z][a-z]{2,})/g, (_m, word) => {
    fixes++;
    return `? ${word}`;
  });

  return { text: out, fixes };
}

/**
 * Normalizes Kenyan currency representations to `KSh <amount>` consistently across prose and tables.
 */
export function normalizeKenyanCurrency(input: string): { text: string; fixes: number } {
  let out = String(input || "");
  let fixes = 0;

  // 1. Replace "KSh. 500" / "Ksh 500" / "KES 500" / "Kshs. 500" / "KSH 500" -> "KSh 500"
  out = out.replace(/\b(?:KES|Kshs?|KSH|K\.Shs?)\.?\s*(\d[\d,.]*(?:\s*(?:million|billion|thousand|m|k|bn))?)\b/g, (m, amt) => {
    const replacement = `KSh ${amt}`;
    if (m !== replacement) fixes++;
    return replacement;
  });

  // 2. Replace standalone "Sh 500" / "Shs. 500" / "Sh. 500" (not preceded by letters like KSh) -> "KSh 500"
  out = out.replace(/(?<![A-Za-z])\bShs?\.?\s*(\d[\d,.]*(?:\s*(?:million|billion|thousand|m|k|bn))?)\b/g, (_m, amt) => {
    fixes++;
    return `KSh ${amt}`;
  });

  // 3. Normalize "KSh. " or "Ksh." before whitespace or parentheses, e.g. "(KES)" -> "(KSh)"
  out = out.replace(/\(\s*(?:KES|Kshs?|KSh\.?|Shs?\.?)\s*\)/g, (m) => {
    if (m !== "(KSh)") fixes++;
    return "(KSh)";
  });
  out = out.replace(/\b(?:KES|Kshs?|KSh\.)\b/g, (m) => {
    if (m !== "KSh") fixes++;
    return "KSh";
  });

  // 4. Clean accidental double "KSh KSh"
  out = out.replace(/\bKSh\s+KSh\b/gi, "KSh");

  return { text: out, fixes };
}

/**
 * Normalizes common US spellings to Kenyan/British textbook spellings safely on plain text.
 * Preserves technical instrument suffixes (e.g., thermometer, ammeter, voltmeter, diameter, perimeter, parameter)
 * and URLs/emails.
 */
export function normalizeKenyanBritishSpelling(input: string): { text: string; fixes: number } {
  let out = String(input || "");
  let fixes = 0;

  // Match case preservation helper
  const matchCase = (source: string, replacement: string): string => {
    if (source === source.toUpperCase()) return replacement.toUpperCase();
    if (source[0] === source[0].toUpperCase()) {
      return replacement[0].toUpperCase() + replacement.slice(1);
    }
    return replacement;
  };

  // Skip URL-like tokens and software/computer program terminology by protecting them temporarily
  const protectedTokens: string[] = [];
  out = out.replace(
    /https?:\/\/[^\s"'<>]+|www\.[^\s"'<>]+|\b[\w.+-]+@[\w-]+\.[\w.-]+\b|\b(?:computer|software|coding|python)\s+programs?\b/gi,
    (m) => {
      const idx = protectedTokens.length;
      protectedTokens.push(m);
      return `__PROT_TOK_${idx}__`;
    }
  );

  const pairs: Array<[RegExp, string]> = [
    // Lengths / SI unit spellings (word-boundary ensures thermometer, ammeter, diameter, parameter stay intact)
    [/\b(kilo|centi|milli|micro|nano)?meters\b/gi, "$1metres"],
    [/\b(kilo|centi|milli|micro|nano)?meter\b/gi, "$1metre"],
    [/\bcentered\b/gi, "centred"],
    [/\bcenters\b/gi, "centres"],
    [/\bcenter\b/gi, "centre"],
    [/\bcolored\b/gi, "coloured"],
    [/\bcolorful\b/gi, "colourful"],
    [/\bcoloring\b/gi, "colouring"],
    [/\bcolors\b/gi, "colours"],
    [/\bcolor\b/gi, "colour"],
    [/\bvapors\b/gi, "vapours"],
    [/\bvapor\b/gi, "vapour"],
    [/\bbehavioral\b/gi, "behavioural"],
    [/\bbehaviors\b/gi, "behaviours"],
    [/\bbehavior\b/gi, "behaviour"],
    [/\banalyzing\b/gi, "analysing"],
    [/\banalyzed\b/gi, "analysed"],
    [/\banalyzes\b/gi, "analyses"],
    [/\banalyze\b/gi, "analyse"],
    [/\bionizing\b/gi, "ionising"],
    [/\bionized\b/gi, "ionised"],
    [/\bionize\b/gi, "ionise"],
    [/\bminimizing\b/gi, "minimising"],
    [/\bminimized\b/gi, "minimised"],
    [/\bminimize\b/gi, "minimise"],
    [/\bcharacterizes\b/gi, "characterises"],
    [/\bcharacterized\b/gi, "characterised"],
    [/\bcharacterize\b/gi, "characterise"],
    [/\batomizers\b/gi, "atomisers"],
    [/\batomizer\b/gi, "atomiser"],
    [/\butilized\b/gi, "utilised"],
    [/\butilize\b/gi, "utilise"],
    [/\brealized\b/gi, "realised"],
    [/\brealize\b/gi, "realise"],
    [/\bvisualize\b/gi, "visualise"],
    [/\bstabilize\b/gi, "stabilise"],
    [/\brecognized\b/gi, "recognised"],
    [/\brecognize\b/gi, "recognise"],
    [/\bstandardize\b/gi, "standardise"],
    [/\bsummarize\b/gi, "summarise"],
    [/\bcategorize\b/gi, "categorise"],
    [/\borganizing\b/gi, "organising"],
    [/\borganized\b/gi, "organised"],
    [/\borganizes\b/gi, "organises"],
    [/\borganize\b/gi, "organise"],
    [/\bfavorable\b/gi, "favourable"],
    [/\bfavors\b/gi, "favours"],
    [/\bfavor\b/gi, "favour"],
    [/\bprograms\b/gi, "programmes"],
    [/\bprogram\b/gi, "programme"],
    [/\blabeling\b/gi, "labelling"],
    [/\blabeled\b/gi, "labelled"],
    // Medical / biology Kenyan/British spellings
    [/\bhemoglobins\b/gi, "haemoglobins"],
    [/\bhemoglobin\b/gi, "haemoglobin"],
    [/\bfetuses\b/gi, "foetuses"],
    [/\bfetus\b/gi, "foetus"],
    [/\bfetal\b/gi, "foetal"],
    [/\besophagus\b/gi, "oesophagus"],
    [/\banemic\b/gi, "anaemic"],
    [/\banemia\b/gi, "anaemia"],
    [/\bdiarrhea\b/gi, "diarrhoea"],
    [/\bedema\b/gi, "oedema"],
    [/\bleukemia\b/gi, "leukaemia"],
    [/\btumors\b/gi, "tumours"],
    [/\btumor\b/gi, "tumour"],
    [/\bmaneuvering\b/gi, "manoeuvring"],
    [/\bmaneuvered\b/gi, "manoeuvred"],
    [/\bmaneuvers\b/gi, "manoeuvres"],
    [/\bmaneuver\b/gi, "manoeuvre"],
  ];

  for (const [rx, template] of pairs) {
    out = out.replace(rx, (full, p1) => {
      const target = template.includes("$1") ? `${p1 || ""}${template.slice(2)}` : template;
      const rep = matchCase(full, target);
      if (rep !== full) fixes++;
      return rep;
    });
  }

  out = out.replace(/__PROT_TOK_(\d+)__/g, (_m, i) => protectedTokens[Number(i)] || _m);
  return { text: out, fixes };
}

/**
 * Applies Kenyan/British spelling normalization across HTML text nodes only,
 * skipping HTML tags, attributes, URLs, <code>, <pre>, <script>, and <style> blocks.
 */
export function normalizeKenyanBritishSpellingInHtml(html: string): {
  html: string;
  fixes: number;
} {
  let fixes = 0;
  let inCodeDepth = 0;
  const parts = String(html || "").split(/(<[^>]+>)/g);
  const transformed = parts.map((part) => {
    if (!part) return part;
    if (part.startsWith("<")) {
      if (/^<(?:code|pre|script|style)\b/i.test(part) && !part.endsWith("/>")) {
        inCodeDepth++;
      } else if (/^<\/(?:code|pre|script|style)\s*>/i.test(part)) {
        inCodeDepth = Math.max(0, inCodeDepth - 1);
      }
      return part;
    }
    if (inCodeDepth > 0 || !part.trim()) return part;
    const res = normalizeKenyanBritishSpelling(part);
    fixes += res.fixes;
    return res.text;
  });
  return { html: transformed.join(""), fixes };
}

/**
 * Strips leaked LLM thinking-out-loud artifacts, reasoning traces, self-talk, and overused robotic filler openers.
 */
export function stripRoboticOpenersAndSelfTalk(html: string): {
  html: string;
  openerFixes: number;
} {
  let out = String(html || "");
  let openerFixes = 0;

  // 1. Remove leaked self-talk paragraphs, reasoning traces, inline "Wait:" / "Actually, let us" / "Let us adjust", or raw Diagram: lines
  const selfTalkRegexes = [
    /<p\b[^>]*>\s*(?:Wait\s*[—–\-:,]|Actually,\s*(?:wait|let(?:'s|\s+us))|Let(?:'s|\s+us)\s+(?:double[- ]check|adjust|recalculate|correct|check)|Hold\s+on,|Net\s+effect:|Credits\s+were|Debits\s+short\s+by|No,\s+keep\s+it\s+exact)[^<]*<\/p>/gi,
    /(<p\b[^>]*>)\s*(?:Wait\s*[—–\-:,]\s*|Actually,\s*(?:wait|let(?:'s|\s+us))[^.?!]*[.?!]\s*|Let(?:'s|\s+us)\s+(?:double[- ]check|adjust)[^.?!]*[.?!]\s*|Net\s+effect:[^.?!]*[.?!]\s*|Credits\s+were[^.?!]*[.?!]\s*)/gi,
    // Catch inline mid-paragraph self-talk sentences
    /\b(?:Wait\s*[:—–]\s*[^.<\n]{6,140}[.?!]|Actually,\s+let(?:'s|\s+us)\s+[^.<\n]{6,140}[.?!]|Let\s+us\s+adjust\s+[^.<\n]{6,140}[.?!])/gi,
    // Catch raw Diagram: ... syntax leaked directly in prose paragraphs
    /<p\b[^>]*>\s*(?:\[?\s*Diagram\s*:\s*[^\]<\n]{4,220}\]?)\s*<\/p>/gi,
  ];

  for (const rx of selfTalkRegexes) {
    out = out.replace(rx, (m, openP) => {
      openerFixes++;
      return typeof openP === "string" && openP.startsWith("<p") ? openP : "";
    });
  }

  // 2. Remove repetitive robotic openers at the start of <p> elements
  const bannedOpenerPatterns: RegExp[] = [
    /(<p\b[^>]*>(?:\s*<(?:strong|em)>)?)\s*In\s+our\s+daily\s+lives,?\s*(?:we\s+(?:often\s+|frequently\s+|regularly\s+)?(?:encounter|see|use|deal\s+with|interact\s+with)\s+)?/gi,
    /(<p\b[^>]*>(?:\s*<(?:strong|em)>)?)\s*In\s+everyday\s+life,?\s*(?:we\s+(?:often\s+|frequently\s+)?(?:encounter|see|use)\s+)?/gi,
    /(<p\b[^>]*>(?:\s*<(?:strong|em)>)?)\s*Welcome,?\s+(?:dear\s+)?students[!.,]?\s*/gi,
    /(<p\b[^>]*>(?:\s*<(?:strong|em)>)?)\s*(?:Have\s+you\s+ever\s+wondered\s+about\s+)/gi,
  ];

  for (const pat of bannedOpenerPatterns) {
    out = out.replace(pat, (_m, prefix) => {
      openerFixes++;
      return prefix;
    });
  }

  // Capitalize the first alphabetic word immediately following a cleaned <p> opener
  if (openerFixes > 0) {
    out = out.replace(/(<p\b[^>]*>(?:\s*<(?:strong|em)>)*\s*)([a-z])/g, (_m, prefix, ch: string) => {
      return `${prefix}${ch.toUpperCase()}`;
    });
  }

  return { html: out, openerFixes };
}

/**
 * Hard-drops Suggested Assessment Rubrics, Core Competencies tables, PCIs, and Values tables from student study guides.
 */
export function stripStudentRubricBloat(html: string): string {
  let out = String(html || "");
  const dropHeadingsRegex = /<(?:h2|h3|h4)\b[^>]*>[^<]*(?:Suggested\s+Assessment\s+Rubric|Core\s+Competencies\s+to\s+be\s+Developed|Pertinent\s+and\s+Contemporary\s+Issues|Values\s+and\s+Attitudes)[^<]*<\/(?:h2|h3|h4)>[\s\S]*?(?=<h[23]\b|$)/gi;
  out = out.replace(dropHeadingsRegex, "");
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Cleans leaked raw HTML attribute fragments like `teacher-lesson-addon">` or malformed `<td colspan=...>` literal text.
 */
export function sanitizeRawHtmlFragments(html: string): string {
  let out = String(html || "");
  out = out
    .replace(/\bteacher-lesson-addon["']?>/gi, "")
    .replace(/&lt;\/?(?:td|th)\b[^&]*colspan[^&]*&gt;/gi, "")
    .replace(/<td\b[^>]*colspan\s*=\s*["']?\d+["']?\s*\/>/gi, "<td></td>")
    .replace(/<th\b[^>]*colspan\s*=\s*["']?\d+["']?\s*\/>/gi, "<th></th>")
    .replace(/(<p\b[^>]*>[^<]*)<(?:td|th)\b[^>]*colspan\s*=\s*["']?\d+["']?[^>]*>([^<]*<\/p>)/gi, "$1$2");
  return out;
}

/**
 * Repairs leaked literal escape sequences (`\n`, `\t`), UTF-8 mojibake (`Ã—`, `Â°`, `â€“`, `â†’`),
 * double-escaped LaTeX delimiters (`\\frac{a}{b}`, `\\times`, `\\sqrt{x}`), and unclosed `$` math runs
 * so science/maths formulas render cleanly in web previews and `.docx` exports.
 */
export function repairCorruptedLatexAndEscapes(html: string): { html: string; fixes: number } {
  let out = String(html || "");
  let fixes = 0;

  // 1. Common UTF-8 / Windows-1252 mojibake sequences
  const mojibakePairs: Array<[RegExp, string]> = [
    [/Ã—/g, "×"],
    [/Ã·/g, "÷"],
    [/Â±/g, "±"],
    [/Â°/g, "°"],
    [/Â²/g, "²"],
    [/Â³/g, "³"],
    [/Âµ/g, "µ"],
    [/â€“/g, "–"],
    [/â€”/g, "—"],
    [/â€™/g, "’"],
    [/â€œ/g, "“"],
    [/â€/g, "”"],
    [/â†’/g, "→"],
    [/â‡Œ/g, "⇌"],
    [/â‰¤/g, "≤"],
    [/â‰¥/g, "≥"],
    [/â‰ˆ/g, "≈"],
    [/â‰ /g, "≠"],
  ];
  for (const [rx, rep] of mojibakePairs) {
    out = out.replace(rx, () => {
      fixes++;
      return rep;
    });
  }

  // 2. Literal escaped \n / \t strings leaked into text nodes (avoiding LaTeX \times / \text / \theta / \tau / \neq)
  out = out.replace(/>([^<]+)</g, (full, textNode: string) => {
    let t = textNode;
    const before = t;
    t = t
      .replace(/\\n(?![a-zA-Z])/g, " ")
      .replace(/\\t(?![a-zA-Z])/g, " ");
    // Convert common leaked inline LaTeX commands to crisp Unicode typography inside text nodes
    t = t
      .replace(/\$\$/g, "$")
      .replace(/\\{1,2}times\b/g, "×")
      .replace(/\\{1,2}div\b/g, "÷")
      .replace(/\\{1,2}pm\b/g, "±")
      .replace(/\\{1,2}cdot\b/g, "·")
      .replace(/\\{1,2}(?:rightarrow|to)\b/g, "→")
      .replace(/\\{1,2}leftarrow\b/g, "←")
      .replace(/\\{1,2}(?:rightleftharpoons|leftrightarrow)\b/g, "⇌")
      .replace(/\\{1,2}leq?\b/g, "≤")
      .replace(/\\{1,2}geq?\b/g, "≥")
      .replace(/\\{1,2}neq?\b/g, "≠")
      .replace(/\\{1,2}approx\b/g, "≈")
      .replace(/\\{1,2}degree\b|\^\s*\{\s*\\circ\s*\}|\^\s*\\circ\b/g, "°")
      .replace(/\\{1,2}(?:Delta|delta)\b/g, "Δ")
      .replace(/\\{1,2}pi\b/g, "π")
      .replace(/\\{1,2}theta\b/g, "θ")
      .replace(/\\{1,2}alpha\b/g, "α")
      .replace(/\\{1,2}beta\b/g, "β")
      .replace(/\\{1,2}gamma\b/g, "γ")
      .replace(/\\{1,2}lambda\b/g, "λ")
      .replace(/\\{1,2}mu\b/g, "μ")
      .replace(/\\{1,2}ohm\b|\\Omega\b/g, "Ω")
      .replace(/\\{1,2}d?frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1/$2)")
      .replace(/\\{1,2}sqrt\{([^{}]+)\}/g, "√($1)")
      .replace(/\\{1,2}text\{([^{}]+)\}/g, "$1")
      .replace(/\\{1,2}mathrm\{([^{}]+)\}/g, "$1")
      .replace(/\\{1,2}(?:left|right)\s*([()[\]|])/g, "$1")
      .replace(/\\{1,2}%/g, "%");

    // Strip orphaned math-mode $...$ wrappers around algebraic expressions (preserve currency $10)
    t = t.replace(/\$(?!\d+(?:[.,]\d+)?\b)([^$\n]{1,120})\$/g, (_m, inner: string) => inner.trim());
    // Strip isolated dangling $ on lines with stray math markers
    t = t.replace(/(^|\s)\$([A-Za-z(])/g, "$1$2");

    if (t !== before) fixes++;
    return `>${t}<`;
  });

  return { html: out, fixes };
}

/**
 * Post-generation figure placement verifier: ensures each figure is unique by media/anchor ID,
 * prevents orphaned repeated figures in the same document, and strips any leaked `[[FIG:...]]` / `[[FIGURE_...]]` tags.
 */
export function verifyAndRepairFigurePlacementHtml(html: string): {
  html: string;
  duplicateIdsRemoved: number;
  leakedTokensStripped: number;
  verifiedFigureCount: number;
} {
  let out = String(html || "");
  let duplicateIdsRemoved = 0;
  let leakedTokensStripped = 0;
  let verifiedFigureCount = 0;

  const seenMediaIds = new Set<string>();
  const seenSrcs = new Set<string>();

  out = out.replace(/<figure\b[\s\S]*?<\/figure>/gi, (figHtml) => {
    const mediaId = (figHtml.match(/\bdata-media-id=["']([^"']+)["']/i)?.[1] || "").trim().toLowerCase();
    const src = (figHtml.match(/\bsrc=["']([^"']+)["']/i)?.[1] || "").trim().toLowerCase();
    if ((mediaId && seenMediaIds.has(mediaId)) || (src && seenSrcs.has(src))) {
      duplicateIdsRemoved++;
      return "";
    }
    if (mediaId) seenMediaIds.add(mediaId);
    if (src) seenSrcs.add(src);
    verifiedFigureCount++;
    return figHtml;
  });

  out = out.replace(
    /<p\b[^>]*>\s*(?:\[\[\s*(?:FIG\s*:|FIGURE|DIAGRAM|CHART|IMG)[^\]]*\]\]|\[VISUAL_(?:TEMPLATE|IMG):[^\]]*\])\s*<\/p>/gi,
    () => {
      leakedTokensStripped++;
      return "";
    }
  );
  out = out.replace(
    /\[\[\s*(?:FIG\s*:|FIGURE|DIAGRAM|CHART|IMG)[^\]]*\]\]|\[VISUAL_(?:TEMPLATE|IMG):[^\]]*\]/gi,
    () => {
      leakedTokensStripped++;
      return "";
    }
  );

  return {
    html: out.replace(/\n{3,}/g, "\n\n").trim(),
    duplicateIdsRemoved,
    leakedTokensStripped,
    verifiedFigureCount,
  };
}

const SUBSTRAND_STOPWORDS = new Set([
  "meaning", "types", "importance", "uses", "overview", "introduction", "curriculum",
  "figure", "diagram", "illustration", "concept", "study", "notes", "lesson", "grade",
  "kenya", "kenyan", "role", "process", "steps", "methods", "factors", "challenges",
  "benefits", "effects", "outcomes", "experiences", "inquiry",
]);

function extractTopicKeywords(text: string): Set<string> {
  return new Set(
    String(text || "")
      .replace(/<[^>]+>/g, " ")
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !SUBSTRAND_STOPWORDS.has(w))
  );
}

/**
 * Ensures figures inside each sub-strand semantically match their sub-strand heading/body
 * and deduplicates repeated figures inside the same sub-strand (`X.Y`).
 */
export function enforceSubStrandDiagramHygiene(html: string): {
  html: string;
  droppedCount: number;
  warnings: string[];
} {
  const parts = String(html || "").split(/(?=<h2\b[^>]*>)/i);
  let droppedCount = 0;
  const warnings: string[] = [];
  let activeSubStrand = "";
  let seenKeysInSubStrand = new Set<string>();

  const cleanedParts = parts.map((part) => {
    const h2Match = part.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
    if (h2Match) {
      const h2Plain = h2Match[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      const subMatch = h2Plain.match(/\b(\d+\.\d+)(?:\.\d+)?\b/);
      if (subMatch && subMatch[1] !== activeSubStrand) {
        activeSubStrand = subMatch[1];
        seenKeysInSubStrand = new Set<string>();
      }
    }

    const headingText = h2Match ? h2Match[1] : "";
    const headingKeys = extractTopicKeywords(headingText);
    const bodyKeys = extractTopicKeywords(part.replace(/<figure\b[\s\S]*?<\/figure>/gi, " "));
    const sectionKeys = new Set([...headingKeys, ...bodyKeys]);

    return part.replace(/<figure\b[\s\S]*?<\/figure>/gi, (figHtml) => {
      const capMatch = figHtml.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
      const altMatch = figHtml.match(/\balt=["']([^"']+)["']/i);
      const srcMatch = figHtml.match(/\bsrc=["']([^"']+)["']/i);
      const capText = (capMatch?.[1] || altMatch?.[1] || "").replace(/<[^>]+>/g, " ").trim();
      const normCap = capText.toLowerCase().replace(/^figure\s*\d+(?:\.\d+)*\s*[:\-–—.]?\s*/i, "").replace(/[^a-z0-9]/g, "");
      const srcKey = (srcMatch?.[1] || "").trim();
      const dedupeKey = srcKey || normCap;

      if (dedupeKey && seenKeysInSubStrand.has(dedupeKey)) {
        droppedCount++;
        warnings.push(`Dropped duplicate figure "${capText.slice(0, 60)}" in sub-strand ${activeSubStrand || "section"}.`);
        return "";
      }

      // Verify figure title/caption shares at least 1 core topic keyword with parent section
      const figKeys = extractTopicKeywords(capText);
      if (headingKeys.size > 0 && figKeys.size >= 2) {
        let overlap = 0;
        for (const fk of figKeys) {
          if (sectionKeys.has(fk)) overlap++;
        }
        // Explicitly reject generic KICD rubric/overview/entrepreneurship diagrams inside unrelated sections like Public Finance
        const explicitMismatch =
          /curriculum\s+overview\s+of\s+outcomes|entrepreneur|ecotourism/i.test(capText) &&
          !/entrepreneur|ecotourism|introduction|prior\s+knowledge/i.test(headingText);
        if (overlap === 0 || explicitMismatch) {
          droppedCount++;
          warnings.push(`Dropped mismatched figure "${capText.slice(0, 60)}" under "${headingText.replace(/<[^>]+>/g, "").trim()}".`);
          return "";
        }
      }

      if (dedupeKey) seenKeysInSubStrand.add(dedupeKey);
      return figHtml;
    });
  });

  return {
    html: cleanedParts.join("").replace(/\n{3,}/g, "\n\n").trim(),
    droppedCount,
    warnings,
  };
}

/**
 * Normalizes spaced-out mnemonics (e.g. `D ebit E xpenses...` -> `Debit: Expenses, Assets, Drawings`).
 */
export function normalizeMnemonics(html: string): string {
  let out = String(html || "");
  out = out
    .replace(/\bD\s+ebit\s+([A-Za-z\s,]+);\s*C\s+redit\s+([A-Za-z\s,]+)\b/gi, "Debit: $1; Credit: $2")
    .replace(/\bD\s*e\s*b\s*i\s*t\s*:\s*/gi, "Debit: ")
    .replace(/\bC\s*r\s*e\s*d\s*i\s*t\s*:\s*/gi, "Credit: ");
  return out;
}

/**
 * Checks Curriculum Design fluff density inside generated HTML.
 */
export function checkFluffRatio(html: string): FluffRatioReport {
  const plain = String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const totalWords = plain ? plain.split(/\s+/).length : 0;
  const fluffMatches: string[] = [];

  for (const rx of CURRICULUM_BOILERPLATE_TERMS) {
    const found = plain.match(rx);
    if (found) {
      fluffMatches.push(...found);
    }
  }

  const fluffWords = fluffMatches.join(" ").split(/\s+/).filter(Boolean).length;
  const fluffDensityRatio = totalWords > 0 ? fluffWords / totalWords : 0;

  return {
    totalWords,
    fluffMatches: Array.from(new Set(fluffMatches)),
    fluffDensityRatio,
    passed: fluffMatches.length === 0 || fluffDensityRatio < 0.015,
  };
}

/**
 * Renumbers Worked Examples sequentially per **Sub-Strand** (e.g., `1.1`, `1.2`, `2.1`)
 * rather than resetting back to `Worked Example 1` on every leaf `1.1.1`, `1.1.2`, `1.1.3` heading!
 */
export function renumberWorkedExamplesBySubStrand(html: string): string {
  const parts = String(html || "").split(/(?=<h2\b[^>]*>)/i);
  let activeSubStrandKey = "";
  let counter = 0;

  return parts
    .map((part) => {
      const h2Match = part.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
      if (h2Match) {
        const plainH2 = h2Match[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        // Extract first two numeric segments X.Y (e.g., "1.1.4" -> "1.1", "2.3" -> "2.3", "3.0.1" -> "3.0")
        const codeMatch = plainH2.match(/\b(\d+\.\d+)(?:\.\d+)*\b/);
        if (codeMatch) {
          const nextSubStrandKey = codeMatch[1];
          if (nextSubStrandKey !== activeSubStrandKey) {
            activeSubStrandKey = nextSubStrandKey;
            counter = 0;
          }
        }
      }
      return part.replace(/\bWorked\s+Example\s+\d+\b/gi, () => {
        counter++;
        return `Worked Example ${counter}`;
      });
    })
    .join("");
}

/**
 * Deduplicates E-E-A-T / Editorial author footers so at most ONE appears at the very bottom.
 */
export function deduplicateEditorialBioFooters(html: string): string {
  let out = String(html || "");
  const footerMatches = Array.from(
    out.matchAll(/<aside\b[^>]*class=["'][^"']*eduauto-author-box[^"']*["'][^>]*>[\s\S]*?<\/aside>/gi)
  );
  if (footerMatches.length > 1) {
    // Keep only the last one, remove earlier ones
    for (let i = 0; i < footerMatches.length - 1; i++) {
      out = out.replace(footerMatches[i][0], "");
    }
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Runs all Phase 4 deterministic QA repairs across generated lesson HTML.
 */
export function runAutomatedQaGate(html: string): QaGateResult {
  let out = String(html || "");
  let spacingFixesCount = 0;
  let currencyFixesCount = 0;

  // 1. Fix inline tag closing glued directly onto an alphanumeric character or opening tag:
  //    e.g., "</strong>A firm" -> "</strong> A firm", "</em>Text" -> "</em> Text", "?<strong>Answer:" -> "? <strong>Answer:"
  out = out.replace(
    /<\/(strong|b|em|i|u|code|span)>([A-Za-z0-9])/gi,
    (_m, tag, nextCh) => {
      spacingFixesCount++;
      return `</${tag}> ${nextCh}`;
    }
  );
  out = out.replace(/(\?)<(strong|b|em|i)>/gi, (_m, q, tag) => {
    spacingFixesCount++;
    return `${q} <${tag}>`;
  });

  // Fix colon right before </strong> followed immediately by text without space: `<strong>Answer:</strong>The...` already caught above,
  // also fix colon inside <strong>: `<strong>Cost of Debt</strong>A firm` -> already caught above;
  // and plain colon inside text: `<strong>Answer:Text</strong>` -> `<strong>Answer: Text</strong>`
  out = out.replace(
    /(<strong>\s*(?:Answer|Final Answer|Given|Known|Given\s*\/\s*Known|Step-by-Step Solution|Key Points?(?:\s*\/\s*Common Pitfalls?)?):)([A-Za-z0-9])/gi,
    (_m, prefix, nextCh) => {
      spacingFixesCount++;
      return `${prefix} ${nextCh}`;
    }
  );

  // 2. Fix text boundary spacing & currency inside HTML text nodes only (never corrupt tag attributes/URLs!)
  out = out.replace(/>([^<]+)</g, (full, textNode: string) => {
    if (!textNode || !textNode.trim()) return full;
    const spaced = fixTextBoundarySpacing(textNode);
    spacingFixesCount += spaced.fixes;
    const curr = normalizeKenyanCurrency(spaced.text);
    currencyFixesCount += curr.fixes;
    return `>${curr.text}<`;
  });

  // 2b. Normalize common US spellings to Kenyan/British textbook spellings (skipping tags, attrs, URLs, code/pre)
  const spellClean = normalizeKenyanBritishSpellingInHtml(out);
  out = spellClean.html;
  const spellingFixesCount = spellClean.fixes;

  // 3. Strip leaked LLM self-talk and overused robotic openers
  const openerClean = stripRoboticOpenersAndSelfTalk(out);
  out = openerClean.html;

  // 3b. Strip student rubric bloat, raw HTML attribute fragments, normalize mnemonics, and repair LaTeX/escapes
  out = stripStudentRubricBloat(out);
  out = sanitizeRawHtmlFragments(out);
  out = normalizeMnemonics(out);
  const latexClean = repairCorruptedLatexAndEscapes(out);
  out = latexClean.html;
  spacingFixesCount += latexClean.fixes;

  // 4. Deduplicate author bio footers if duplicated & enforce sub-strand figure semantic hygiene
  out = deduplicateEditorialBioFooters(out);
  const diagramHygiene = enforceSubStrandDiagramHygiene(out);
  out = diagramHygiene.html;

  // 5. Inspect remaining fluff & any unrendered visual tags
  const fluff = checkFluffRatio(out);
  const unrenderedTags = Array.from(
    out.matchAll(/\[\[\s*(?:FIG\s*:|FIGURE|DIAGRAM|CHART|IMG)[^\]]*\]\]|\[VISUAL_(?:TEMPLATE|IMG):[^\]]*\]/gi)
  ).map((m) => m[0]);

  const warnings: string[] = [...diagramHygiene.warnings];
  if (fluff.fluffMatches.length > 0) {
    warnings.push(
      `Detected Curriculum Design boilerplate terms: ${fluff.fluffMatches.slice(0, 5).join(", ")}`
    );
  }
  if (unrenderedTags.length > 0) {
    warnings.push(`Found ${unrenderedTags.length} unrendered visual anchor tag(s).`);
  }

  return {
    cleanedHtml: out.trim(),
    warnings,
    removedFluffMatches: fluff.fluffMatches,
    unrenderedTags,
    spacingFixesCount,
    currencyFixesCount,
    openerFixesCount: openerClean.openerFixes,
    spellingFixesCount,
  };
}
