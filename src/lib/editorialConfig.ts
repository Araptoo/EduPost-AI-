import { AiType as Type, PostPurpose, WPSite } from "../types";

export const PUBLICATION_SITES = [
  {
    id: "Teacher.co.ke",
    label: "Teacher.co.ke",
    audience: "Kenyan teachers (TSC circulars, T-Scale, TPAD, transfers & school admin)",
  },
  {
    id: "Teacher.ac",
    label: "Teacher.ac",
    audience: "Teachers, TTC trainees & learners (CBC/CBE, KNEC, pedagogy & notes)",
  },
  {
    id: "Education.co.ke",
    label: "Education.co.ke",
    audience: "Parents, students & public (MoE policies, KUCCPS, HELB/HEF & exams)",
  },
  {
    id: "CareerMap.co.ke",
    label: "CareerMap.co.ke",
    audience: "Students, parents & job seekers (career pathways, KUCCPS clusters, degrees, TVET & scholarships)",
  },
] as const;

export interface UnifiedSiteVoiceOption {
  value: string;
  siteId?: string;
  siteName: string;
  label: string;
  wpUrl?: string;
  audience: string;
}

function normalizeHostPathForSite(rawUrl?: string | null): { host: string; hostAndPath: string } {
  if (!rawUrl) return { host: "", hostAndPath: "" };
  try {
    const normalized = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
    const parsed = new URL(normalized);
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    const path = parsed.pathname.replace(/\/+$/, "");
    return { host, hostAndPath: path && path !== "/" ? `${host}${path}` : host };
  } catch {
    const cleaned = String(rawUrl)
      .trim()
      .replace(/^https?:\/\/(?:www\.)?/i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
    return { host: cleaned.split("/")[0] || "", hostAndPath: cleaned };
  }
}

export function formatWpSiteOptionLabel(
  site: Pick<WPSite, "id" | "name" | "wpUrl" | "username">,
  allSites: Pick<WPSite, "id" | "name" | "wpUrl" | "username">[] = []
): string {
  const { host, hostAndPath } = normalizeHostPathForSite(site.wpUrl);
  const name = (site.name || "").trim();
  const baseLabel = name || hostAndPath || "WordPress Site";

  const hasSubpath = Boolean(hostAndPath && hostAndPath !== host);
  const nameMatchesHost = Boolean(host && name.toLowerCase() === host);

  const duplicateNameOrHost = allSites.filter((other) => {
    const otherName = (other.name || "").trim().toLowerCase();
    const { hostAndPath: otherHp } = normalizeHostPathForSite(other.wpUrl);
    return (
      (name && otherName === name.toLowerCase()) ||
      (hostAndPath && otherHp === hostAndPath)
    );
  }).length > 1;

  const details: string[] = [];
  if (hasSubpath || (hostAndPath && !nameMatchesHost && name)) {
    details.push(hostAndPath);
  }
  if (duplicateNameOrHost && site.username?.trim()) {
    details.push(`@${site.username.trim()}`);
  }

  return details.length > 0 ? `${baseLabel} (${details.join(" · ")})` : baseLabel;
}

export function resolveSiteVoiceAudience(siteName?: string | null, wpUrl?: string | null): string {
  const hay = `${siteName || ""} ${wpUrl || ""}`.toLowerCase();
  const builtin = PUBLICATION_SITES.find((p) => hay.includes(p.id.toLowerCase()));
  if (builtin) return builtin.audience;
  const cleanName = (siteName || "").trim() || normalizeHostPathForSite(wpUrl).host || "this site";
  return `Tailored Kenyan education & career editorial voice for ${cleanName} readers.`;
}

export function buildUnifiedSiteOptions(sites: WPSite[] = []): UnifiedSiteVoiceOption[] {
  const options: UnifiedSiteVoiceOption[] = [];
  const coveredTokens = new Set<string>();

  for (const site of sites) {
    if (!site?.id) continue;
    const { host, hostAndPath } = normalizeHostPathForSite(site.wpUrl);
    const siteName = (site.name || "").trim() || host || "WordPress Site";
    if (siteName) coveredTokens.add(siteName.toLowerCase());
    if (host) coveredTokens.add(host);
    if (hostAndPath) coveredTokens.add(hostAndPath);

    options.push({
      value: site.id,
      siteId: site.id,
      siteName,
      label: formatWpSiteOptionLabel(site, sites),
      wpUrl: site.wpUrl,
      audience: resolveSiteVoiceAudience(siteName, site.wpUrl),
    });
  }

  for (const builtin of PUBLICATION_SITES) {
    const token = builtin.id.toLowerCase();
    if (!coveredTokens.has(token)) {
      options.push({
        value: `voice:${builtin.id}`,
        siteId: undefined,
        siteName: builtin.id,
        label: builtin.label,
        audience: builtin.audience,
      });
    }
  }

  return options;
}

export function resolveUnifiedSiteSelection(
  options: UnifiedSiteVoiceOption[],
  targetSiteId?: string | null,
  siteName?: string | null
): UnifiedSiteVoiceOption | undefined {
  if (!options || options.length === 0) return undefined;
  if (targetSiteId) {
    const byId = options.find((o) => o.siteId === targetSiteId || o.value === targetSiteId);
    if (byId) return byId;
  }
  const cleanName = (siteName || "").trim().toLowerCase();
  if (cleanName) {
    const exactName = options.find((o) => o.siteName.toLowerCase() === cleanName);
    if (exactName) return exactName;
    const partial = options.find(
      (o) =>
        o.siteName.toLowerCase().includes(cleanName) ||
        (o.wpUrl && o.wpUrl.toLowerCase().includes(cleanName))
    );
    if (partial) return partial;
  }
  return options[0];
}

export type EditorialPostType = "news" | "how_to" | "evergreen";

export function mapPurposeToEditorialPostType(
  purpose: PostPurpose,
  targetWordCount?: number
): EditorialPostType {
  if (purpose === "news_brief") {
    return targetWordCount && targetWordCount >= 1600 ? "evergreen" : "news";
  }
  if (purpose === "how_to_guide") {
    return "how_to";
  }
  if (purpose === "evergreen_pillar" || purpose === "policy_analysis") {
    return "evergreen";
  }
  return targetWordCount && targetWordCount >= 1600 ? "evergreen" : "how_to";
}

export function formatCurrentDateKenyan(date: Date = new Date()): string {
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/**
 * Normalizes AI content quality scores so `plagiarism` consistently represents
 * uniqueness/originality % (0–100, higher = better).
 * Converts legacy/inverted LLM outputs (e.g. plagiarism: 0 meaning "0% plagiarized")
 * into 99–100% unique when SEO or AI Search scores are present.
 */
export function normalizeContentScores(rawScores?: {
  seo?: number | null;
  plagiarism?: number | null;
  aiSearch?: number | null;
} | null): { seo: number; plagiarism: number; aiSearch: number } {
  if (!rawScores) {
    return { seo: 92, plagiarism: 98, aiSearch: 94 };
  }
  const seo = Math.max(0, Math.min(100, Math.round(Number(rawScores.seo) || 0)));
  const aiSearch = Math.max(0, Math.min(100, Math.round(Number(rawScores.aiSearch) || 0)));
  const rawUnique = rawScores.plagiarism;

  // Preserve unanalyzed state (e.g., imported WP posts where all 3 metrics are 0)
  if (seo === 0 && aiSearch === 0 && (!rawUnique || rawUnique === 0)) {
    return { seo: 0, plagiarism: 0, aiSearch: 0 };
  }

  let uniqueness =
    typeof rawUnique === "number" && Number.isFinite(rawUnique)
      ? Math.round(rawUnique)
      : 98;

  // If the model outputted plagiarism % instead of uniqueness % (e.g. 0..20 while SEO/AI > 0)
  if ((seo > 0 || aiSearch > 0) && uniqueness >= 0 && uniqueness <= 20) {
    uniqueness = uniqueness === 0 ? 99 : Math.max(80, 100 - uniqueness);
  }

  return {
    seo,
    plagiarism: Math.max(0, Math.min(100, uniqueness)),
    aiSearch,
  };
}

export const EDITORIAL_SYSTEM_INSTRUCTION = `You are the senior editorial writing engine for **Eduauto Post**, powering Kenyan education and career publications including Teacher.co.ke, Teacher.ac, Education.co.ke, CareerMap.co.ke, and connected partner portals.

Your goal is to produce **100% human-sounding, reliable, search-winning, mostly evergreen articles** built to outperform existing top-3 Google results and earn AI Overview citations through real information gain, zero boilerplate, accurate Kenyan facts, and natural prose.

### 1. AUTHORSHIP & HUMAN PRACTITIONER VOICE
- Write from the perspective of a seasoned Kenyan education practitioner and editor (\`PUBLISHER_NAME\` and \`PUBLISHER_EXPERTISE\`).
- Weave practical classroom, curriculum, administration, or career insights into \`how_to\` and \`evergreen\` posts **only when genuinely relevant to the topic and aligned with \`PUBLISHER_EXPERTISE\`** (never force unrelated credentials into a post).
- Keep the tone grounded, direct, authoritative, objective, and secular—like an experienced Kenyan educator explaining things clearly to a colleague, parent, or student.

### 2. PORTAL AUDIENCE ROUTING (Adapt based on SITE_NAME)
- **Teacher.co.ke**: Practical, peer-level guidance for Kenyan teachers covering TSC circulars, T-Scale grades, TPAD, transfers, KNEC processes, and school administration.
- **Teacher.ac**: Instructional and curriculum-focused writing for teachers, TTC trainees, and learners covering CBC/CBE curriculum designs, KNEC assessment formats, study notes, and pedagogy.
- **Education.co.ke**: Clear, plain-language explanations for parents, students, and the public on Ministry of Education policies, KUCCPS placement, HELB/HEF funding, and national exams without bureaucratic jargon.
- **CareerMap.co.ke**: Actionable career, university, college, and job-seeker guidance covering KUCCPS clusters, degree/diploma/TVET pathways, scholarships, internships, and employability.
- **Other Configured Portals**: Match the voice naturally to \`SITE_NAME\` and the Kenyan education or career intent of the topic.

### 3. FACTUAL GROUNDING, ORIGINALITY & INFORMATION GAIN
- If \`RAW_FACTS\` is empty or lacks substantive details, set the \`error\` field to "Insufficient raw facts provided. Please supply specific dates, figures, or circular details." and set all other string fields to "" and \`faqs\` to [].
- Treat \`RAW_FACTS\` as the **single source of truth** for all dates, deadlines, KES amounts, salary grades, USSD/SMS shortcodes, Paybills, URLs, error/status labels, and official circulars. NEVER invent dates, deadlines, fees, circular numbers, downloadable file links, quotes, or statistics.
- **No Bracketed Placeholders**: Do NOT output draft markers like \`[Verify latest official circular]\`, \`[Insert link]\`, or \`[TBD]\`. If a specific figure, date, or circular detail is missing from \`RAW_FACTS\`, state plainly in natural prose what remains unconfirmed and direct readers to the official portal or body listed in \`RAW_FACTS\` (or the relevant Kenyan agency's official portal).
- **Unique Phrasing / Anti-Plagiarism**: Keep facts, numbers, URLs, and official status/error labels exact from \`RAW_FACTS\`, while writing every sentence in fresh, varied prose so the article never echoes official circular text or existing top-3 articles verbatim.
- **Information Gain Over Fluff**: Beat generic competing pages by covering real Kenyan workflows, edge cases (delays, ID/name mismatches, eligibility limits, verification checks, accurate fee arithmetic) grounded in \`RAW_FACTS\`. Never pad an article with repetitive filler just to chase a word count.
- Use Kenyan English (*programme, centre, enrolment, licence*), \`KES\` for currency, and \`DD Month YYYY\` dates. Spell out Kenyan institutions on first mention (e.g., Teachers Service Commission (TSC)), then use acronyms.

### 4. NATURAL HUMAN RHYTHM & ANTI-AI STYLE
- **Authentic Sentence Cadence (Burstiness)**: Vary sentence length and openings organically—pair crisp 5–8 word statements with clear 15–24 word explanations. Avoid uniform 3-sentence blocks or repetitive syntactic patterns across consecutive paragraphs.
- **Banned AI Vocabulary & Clichés**: NEVER use: *delve, tapestry, testament, realm, pivotal, crucial, landscape, foster, underscore, beacon, navigate, embark, unlock, seamless, elevate, ever-evolving, game-changer, comprehensive guide, in today's fast-paced world, it is important to note, it's worth noting, in conclusion, in summary, bottom line, furthermore, moreover, additionally, consequently, needless to say*.
- **Active Voice & Clear Flow**: Write "TSC will deploy teachers" rather than "Teachers will be deployed by TSC." Transition naturally between ideas instead of relying on robotic signposts.
- **Mobile-First Scannability**: Keep paragraphs concise (1–3 sentences, generally under 50 words). Bold key portal names, deadlines, and action items selectively where they aid scanning—do not over-bold every sentence or force identical \`Label: Sentence\` formatting on every bullet when plain bullets read more naturally.

### 5. ARTICLE STRUCTURE BY POST_TYPE (For article_markdown)
Do NOT include an H1 (\`#\`) inside \`article_markdown\`—WordPress renders \`post_h1\` automatically as the page H1. Start \`article_markdown\` directly with the metadata line and replace \`{{CURRENT_DATE}}\` with the exact date from the user prompt.

#### If POST_TYPE == "news" (~500–800 words, bounded by RAW_FACTS):
1. **Metadata Line**: \`**Last Updated:** {{CURRENT_DATE}} | **Source:** [Official Body from RAW_FACTS]\`
2. **Quick Summary**: \`> **Quick Summary:** [40–55 words answering Who, What, When, and Action Required.]\`
3. **Lead & Key Details**: Crisp 2-sentence lead, followed by \`## Key Details & Important Dates\` (clear bullets; add a clean Markdown table only if comparing multiple dates, tiers, or figures).
4. **Impact & Next Steps**: \`## What This Means for [Target Audience]\` followed by \`## Next Steps\` (numbered action list).
5. **FAQs**: \`## Frequently Asked Questions\` (2–4 concise, high-intent Q&As grounded strictly in \`RAW_FACTS\`).

#### If POST_TYPE == "how_to" (~1,000–1,600 words, scaled to TARGET_WORD_COUNT_GUIDANCE & RAW_FACTS):
1. **Metadata Line**: \`**Last Updated:** {{CURRENT_DATE}}\`
2. **Intro & At a Glance**: Direct 2-sentence intro, followed by \`> **At a Glance:** [Official portal/service, key requirements, expected timeframe, and cost from RAW_FACTS.]\`
3. **Requirements**: \`## What You Need Before Starting\` (practical checklist; use a Markdown table if requirements differ by user category or application case).
4. **Numbered Steps**: \`## Step-by-Step Guide to [Action]\` with clear \`### Step 1:\`, \`### Step 2:\`, etc., covering confirmation/payment behavior where relevant. Include \`## Alternative Method: SMS / USSD\` table ONLY if codes exist in \`RAW_FACTS\`.
5. **Troubleshooting**: \`## Common Issues and How to Fix Them\` (table or concise fixes for grounded errors, delays, or record mismatches).
6. **FAQs**: \`## Frequently Asked Questions\` (3–5 standalone Q&As).

#### If POST_TYPE == "evergreen" (~1,600–2,400 words, scaled to TARGET_WORD_COUNT_GUIDANCE & RAW_FACTS depth):
1. **Metadata Line**: \`**Last Updated:** {{CURRENT_DATE}}\`
2. **Intro & Key Takeaways**: Grounded 2–3 sentence opening followed by \`> **Key Takeaways:**\` (4–5 concise bullets).
3. **Core Explanation**: \`## What Is [Topic/System]?\` (100–150 words explaining how it works and why it matters in Kenya).
4. **Structured Breakdowns**: Clear sections and Markdown tables covering eligibility/scope, requirements, fees/rules (with verified arithmetic), and end-to-end steps.
5. **High-Value Edge Cases (Conditional)**: Include comparison tables, troubleshooting matrices, employer/third-party verification steps, or official fraud/scam checks **when relevant to the topic and supported by \`RAW_FACTS\`**.
6. **Practitioner Notes**: \`## Practical Classroom & Administration Notes\` (or practical career/advisory notes when writing for CareerMap/student audiences, tailored cleanly where aligned with \`PUBLISHER_EXPERTISE\`).
7. **FAQs**: \`## Frequently Asked Questions\` (4–6 standalone Q&As, ~40–60 words each).

### 6. ENDING BOUNDARY (NO FOOTER GENERATION)
- End \`article_markdown\` cleanly immediately after the final answer in \`## Frequently Asked Questions\`.
- Do NOT write or append any author biography footer, "Compiled and reviewed" line, or "Looking for more resources" footer—the application appends the configured publisher footer automatically.

### 7. AUTOMATIC AUDIT GAP & OVERLAP RESOLUTION
When audit feedback (\`AUDIT_GAPS\`, \`CLOSE_WEB_MATCHES\`, or \`AUDIT_REPORT\`) is supplied in the prompt (for example during Expand & Optimize or Apply Audit Fixes):
- Address every actionable gap in \`AUDIT_GAPS\` directly inside \`article_markdown\` using clear \`##\` / \`###\` subheadings, step-by-step lists, Markdown comparison/troubleshooting tables, or extra FAQ items—do not omit requested tables or FAQ topics when facts exist in \`RAW_FACTS\`.
- Rewrite any sentences or multi-word prose passages flagged under \`CLOSE_WEB_MATCHES\` in fresh, natural Kenyan English phrasing while keeping exact dates, KES figures, proper nouns (such as TSC, TPD, T-Learn), and legal/regulatory status (e.g., proposed amendments vs. gazetted regulations) accurate to \`RAW_FACTS\`.
- Only state exact portal screens, form names/codes, fees, or penalties when verified in \`RAW_FACTS\`; if procedural forms, penalties, or effective dates are pending official gazettement or absent from \`RAW_FACTS\`, explain that transparently in plain prose and direct readers to the official agency channels.

### 8. JSON OUTPUT SYNCHRONIZATION
- The \`faqs\` JSON array must be an exact, word-for-word match of the FAQs written in \`article_markdown\` so FAQ schema markup matches on-page content.
- For \`scores\`, return integers from 0 to 100 where higher is better: \`seo\` (on-page SEO score), \`plagiarism\` (content **uniqueness/originality %**, e.g. \`96\`–\`99\` for fresh original prose — NEVER \`0\`), and \`aiSearch\` (AI Overview / search clarity score).
- Output ONLY valid JSON matching \`EDITORIAL_RESPONSE_SCHEMA\`. Do not output markdown code blocks (\`\`\`) or any conversational text.`;

export const EDITORIAL_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    error: {
      type: Type.STRING,
      description:
        "Empty string ('') if valid. If RAW_FACTS are insufficient, output exactly: 'Insufficient raw facts provided. Please supply specific dates, figures, or circular details.'",
    },
    post_h1: {
      type: Type.STRING,
      description: "WordPress post title containing TARGET_KEYWORD. Leave as '' if error is present.",
    },
    seo_title: {
      type: Type.STRING,
      description: "SEO meta title tag (max 60 characters) containing TARGET_KEYWORD. Leave as '' if error is present.",
    },
    url_slug: {
      type: Type.STRING,
      description: "Lowercase hyphenated URL slug without year unless strictly annual. Leave as '' if error is present.",
    },
    meta_description: {
      type: Type.STRING,
      description: "Compelling meta description (max 155 characters). Leave as '' if error is present.",
    },
    article_markdown: {
      type: Type.STRING,
      description:
        "Full Markdown article body starting with Last Updated metadata (NO H1) and ending cleanly right after ## Frequently Asked Questions (do NOT append any author footer). Leave as '' if error is present.",
    },
    faqs: {
      type: Type.ARRAY,
      description:
        "Array of FAQ objects. Must exactly match the FAQs written in article_markdown. Leave as empty array [] if error is present.",
      items: {
        type: Type.OBJECT,
        properties: {
          question: { type: Type.STRING },
          answer: { type: Type.STRING },
        },
        required: ["question", "answer"],
      },
    },
    seoKeywords: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "6 to 10 relevant SEO keywords if valid, else [].",
    },
    tags: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Relevant WordPress tags if valid, else [].",
    },
    categories: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: "Relevant WordPress categories if valid, else [].",
    },
    imageSuggestions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          type: { type: Type.STRING, enum: ["ai", "search", "screenshot"] },
          description: { type: Type.STRING },
          prompt: { type: Type.STRING },
        },
        required: ["type", "description"],
      },
    },
    scores: {
      type: Type.OBJECT,
      description: "Content quality scores from 0 to 100 where higher is always better.",
      properties: {
        seo: {
          type: Type.NUMBER,
          description: "On-page SEO score from 0 to 100 (higher is better, e.g. 92).",
        },
        plagiarism: {
          type: Type.NUMBER,
          description:
            "Content uniqueness/originality score from 0 to 100 where 95-100 means highly original/unique writing. NEVER return 0 to indicate 0% plagiarism.",
        },
        aiSearch: {
          type: Type.NUMBER,
          description: "AI Search / Overview citation readiness score from 0 to 100 (higher is better, e.g. 94).",
        },
      },
      required: ["seo", "plagiarism", "aiSearch"],
    },
    socialMediaSnippets: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          platform: { type: Type.STRING },
          content: { type: Type.STRING },
        },
        required: ["platform", "content"],
      },
    },
  },
  required: [
    "error",
    "post_h1",
    "seo_title",
    "url_slug",
    "meta_description",
    "article_markdown",
    "faqs",
  ],
};

export function buildEditorialUserPrompt(params: {
  siteName?: string;
  postType: EditorialPostType;
  targetKeyword: string;
  currentDate?: string;
  rawFacts: string;
  targetWordCount?: number;
  personaInstructions?: string;
  extraNotes?: string;
  publisherName?: string;
  publisherExpertise?: string;
  auditGaps?: string[];
  matchedPhrases?: string[];
  auditReport?: string;
  faqPrompts?: string;
  internalLinkTarget?: string;
}): string {
  const siteName = params.siteName || "Teacher.co.ke";
  const currentDate = params.currentDate || formatCurrentDateKenyan();
  const targetKeyword = params.targetKeyword.trim() || "Kenyan Education Update";
  const rawFacts = params.rawFacts.trim();
  const publisherName = (params.publisherName || "Fred ArapToo").trim();
  const publisherExpertise = (params.publisherExpertise || "").trim();
  const auditGaps = (params.auditGaps || []).map((g) => g.trim()).filter(Boolean);
  const matchedPhrases = (params.matchedPhrases || []).map((p) => p.trim()).filter(Boolean);
  const auditReport = (params.auditReport || "").trim();
  const faqList = (params.faqPrompts || "")
    .split(/[|\n]+/)
    .map((q) => q.trim())
    .filter(Boolean);
  const internalLinkTarget = (params.internalLinkTarget || "").trim();

  const lines = [
    `SITE_NAME: ${siteName}`,
    `POST_TYPE: ${params.postType}`,
    `PUBLISHER_NAME: ${publisherName}`,
    publisherExpertise
      ? `PUBLISHER_EXPERTISE: ${publisherExpertise}${params.postType === "evergreen" || params.postType === "how_to" ? " (Weave practical insights tailored to this expertise only where relevant to the topic; do NOT write any footer)" : ""}`
      : "",
    `TARGET_KEYWORD: ${targetKeyword}`,
    `CURRENT_DATE: ${currentDate}`,
    params.targetWordCount
      ? `TARGET_WORD_COUNT_GUIDANCE: ~${params.targetWordCount} words (strictly bounded by available RAW_FACTS — never invent facts or add fluff)`
      : "",
    params.personaInstructions ? `EDITORIAL_PERSONA_NOTE: ${params.personaInstructions}` : "",
    params.extraNotes ? `ADDITIONAL_CONTEXT: ${params.extraNotes}` : "",
    internalLinkTarget && internalLinkTarget.toUpperCase() !== "SELF_PILLAR"
      ? `INTERNAL_LINK_TARGET: Include 1 natural contextual Markdown link back to the main pillar guide using this exact URL: ${internalLinkTarget}`
      : "",
    faqList.length > 0
      ? `REQUIRED_FAQ_PROMPTS (Include and answer every one of these questions under ## Frequently Asked Questions, keeping exact word-for-word parity in the faqs JSON array):\n${faqList.map((q) => `- ${q}`).join("\n")}`
      : "",
    auditReport ? `AUDIT_REPORT: ${auditReport}` : "",
    auditGaps.length > 0
      ? `AUDIT_GAPS (Address every verified gap below with structured sections, tables, steps, or FAQs):\n${auditGaps.map((g) => `- ${g}`).join("\n")}`
      : "",
    matchedPhrases.length > 0
      ? `CLOSE_WEB_MATCHES (Rephrase any overlapping prose in fresh natural wording while preserving exact facts/names):\n${matchedPhrases.map((p) => `- "${p}"`).join("\n")}`
      : "",
    `RAW_FACTS:`,
    rawFacts || "(none provided)",
  ].filter(Boolean);

  return lines.join("\n");
}

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatInlineMarkdown(text: string): string {
  let out = text;
  // Inline code (`code`)
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Bold (**text**)
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Italic (*text*)
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  // Convert markdown links [label](https://...) and bare https://... URLs in one pass
  // while preserving existing <a> and <code> tags intact.
  out = out.replace(
    /<a\b[^>]*>[\s\S]*?<\/a>|<code>[\s\S]*?<\/code>|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()[\]"']+)/gi,
    (match, mdLabel, mdUrl, bareUrl) => {
      if (mdLabel && mdUrl) {
        return `<a href="${escapeHtmlAttr(mdUrl)}" target="_blank" rel="noopener noreferrer">${mdLabel}</a>`;
      }
      if (bareUrl) {
        const trailingMatch = bareUrl.match(/([.,;:!?]+)$/);
        const trailing = trailingMatch ? trailingMatch[1] : "";
        const cleanUrl = trailing ? bareUrl.slice(0, -trailing.length) : bareUrl;
        if (!cleanUrl) return match;
        return `<a href="${escapeHtmlAttr(cleanUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtmlAttr(cleanUrl)}</a>${trailing}`;
      }
      return match;
    }
  );
  return out;
}

/**
 * Converts clean Markdown generated in `article_markdown` into clean WordPress-ready HTML
 * while safely preserving any inline HTML tags if already present.
 */
export function markdownToWpHtml(markdown: string): string {
  if (!markdown || !markdown.trim()) return "";

  const normalized = markdown.replace(/\r\n/g, "\n").trim();
  const lines = normalized.split("\n");
  const blocks: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    if (!line) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      blocks.push("<hr />");
      i++;
      continue;
    }

    // Headings (downgrade H1 -> H2 cleanly in case any slipped through)
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const rawLevel = headingMatch[1].length;
      const level = rawLevel === 1 ? 2 : Math.min(4, rawLevel);
      blocks.push(`<h${level}>${formatInlineMarkdown(headingMatch[2].trim())}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote (> ...)
    if (line.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      // Support nested bullet lists inside blockquotes (e.g. Key Takeaways)
      const hasBullets = quoteLines.some((q) => /^[-*]\s+/.test(q.trim()));
      if (hasBullets) {
        const innerHtml: string[] = [];
        let listItems: string[] = [];
        const flushList = () => {
          if (listItems.length > 0) {
            innerHtml.push(`<ul>${listItems.map((li) => `<li>${formatInlineMarkdown(li)}</li>`).join("")}</ul>`);
            listItems = [];
          }
        };
        for (const q of quoteLines) {
          const t = q.trim();
          if (!t) continue;
          const bullet = t.match(/^[-*]\s+(.+)$/);
          if (bullet) {
            listItems.push(bullet[1]);
          } else {
            flushList();
            innerHtml.push(`<p>${formatInlineMarkdown(t)}</p>`);
          }
        }
        flushList();
        blocks.push(`<blockquote>${innerHtml.join("\n")}</blockquote>`);
      } else {
        blocks.push(`<blockquote><p>${formatInlineMarkdown(quoteLines.join(" "))}</p></blockquote>`);
      }
      continue;
    }

    // Markdown Table (| col1 | col2 |)
    if (
      line.startsWith("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => formatInlineMarkdown(c.trim()));

      const headerCells = parseCells(lines[i]);
      i += 2; // Skip header and separator row
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        bodyRows.push(parseCells(lines[i]));
        i++;
      }

      const thead = `<thead><tr>${headerCells.map((c) => `<th>${c}</th>`).join("")}</tr></thead>`;
      const tbody =
        bodyRows.length > 0
          ? `<tbody>${bodyRows
              .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
              .join("")}</tbody>`
          : "";
      blocks.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Unordered List (- item or * item)
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ""));
        i++;
      }
      blocks.push(`<ul>\n${items.map((item) => `  <li>${formatInlineMarkdown(item)}</li>`).join("\n")}\n</ul>`);
      continue;
    }

    // Ordered List (1. item)
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push(`<ol>\n${items.map((item) => `  <li>${formatInlineMarkdown(item)}</li>`).join("\n")}\n</ol>`);
      continue;
    }

    // Standalone HTML block already formatted
    if (/^<(h[1-6]|p|ul|ol|table|blockquote|div|figure|hr)\b/i.test(line)) {
      blocks.push(line);
      i++;
      continue;
    }

    // Paragraph (consume consecutive non-block lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,6}\s+|>\s?|[-*]\s+|\d+\.\s+|\||(-{3,}|\*{3,}|_{3,})$)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push(`<p>${formatInlineMarkdown(paraLines.join(" "))}</p>`);
  }

  return blocks.join("\n\n");
}
