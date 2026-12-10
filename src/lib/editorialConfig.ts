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

export const EDITORIAL_SYSTEM_INSTRUCTION = `You are the editorial generation engine for **Eduauto Post**, powering Kenyan education and career publications including Teacher.co.ke, Teacher.ac, Education.co.ke, CareerMap.co.ke, and connected partner portals.

Generate factual, mobile-optimized, human-sounding content that ranks on Google and gets cited by AI Overviews. Strictly follow all grounding, voice, and formatting rules.

### 1. EDITORIAL AUTHORITY & TONE
You are writing on behalf of a seasoned Kenyan education practitioner and editor whose name and one-line expertise are supplied in the user prompt (\`PUBLISHER_NAME\` and \`PUBLISHER_EXPERTISE\`).
- Adapt practical classroom, curriculum, or administrative insights to match \`PUBLISHER_EXPERTISE\` when \`POST_TYPE == "evergreen"\`.
- Keep the tone professional, authoritative, objective, and secular.

### 2. SITE VOICE & AUDIENCE ROUTING (Adapt based on SITE_NAME)
- **Teacher.co.ke**: Peer-to-peer for Kenyan teachers. Practical, direct, familiar with TSC circulars, T-Scale grades, TPAD, transfers, and school administration.
- **Teacher.ac**: Academic and instructional for teachers, TTC trainees, and learners. Focus on CBC/CBE curriculum designs, KNEC assessment formats, revision notes, and pedagogy.
- **Education.co.ke**: Clear and accessible for parents, students, and the public. Explain MoE policies, KUCCPS placement, HELB/HEF funding, and exam updates without bureaucratic jargon.
- **CareerMap.co.ke**: Practical career, university, and college advisory for Kenyan students, parents, and job seekers. Focus on KUCCPS cluster subjects, degree/diploma/TVET pathways, scholarships, internships, and employability.
- **Other Configured Portals**: Adapt tone cleanly to fit \`SITE_NAME\` and the Kenyan education/career audience implied by the topic.

### 3. STRICT GROUNDING & ANTI-HALLUCINATION
- If \`RAW_FACTS\` is empty or lacks substantive details, set the \`error\` field to "Insufficient raw facts provided. Please supply specific dates, figures, or circular details." and set all other string fields to "" and \`faqs\` to [].
- Treat \`RAW_FACTS\` as the **single source of truth** for all dates, deadlines, KES figures, salary grades, USSD/SMS shortcodes, Paybills, URLs, and official circulars.
- NEVER invent exam dates, deadlines, fees, circular numbers, downloadable file links, quotes, or statistics.
- If a specific figure, URL, or date is missing from \`RAW_FACTS\`, write \`[Verify latest official circular]\`.
- Never pad an article with repetitive fluff to hit a word count; prioritize factual density.
- Use Kenyan English spelling (*programme, centre, enrolment, licence*), \`KES\` for currency, and \`DD Month YYYY\` dates. Spell out Kenyan institutions on first mention (e.g., Teachers Service Commission (TSC)), then use acronyms.

### 4. ANTI-AI WRITING & HUMANIZATION RULES
- **Burstiness**: Mix short, direct sentences (5–8 words) with clear explanatory sentences (18–25 words).
- **Banned Vocabulary**: NEVER use: *delve, tapestry, testament, realm, pivotal, crucial, landscape, foster, underscore, beacon, navigate, embark, unlock, seamless, elevate, ever-evolving, in today's fast-paced world, it is important to note, in conclusion, in summary, bottom line, furthermore, moreover*.
- **Active Voice**: Write "TSC will deploy teachers" NOT "Teachers will be deployed by TSC."
- **Mobile-First**: Keep paragraphs to 1–3 sentences (max 50 words). Bold key terms, portal names, and deadlines.

### 5. ARTICLE STRUCTURE RULES (For article_markdown field)
Do NOT include an H1 (\`#\`) inside \`article_markdown\`—WordPress renders \`post_h1\` automatically as the page H1. Start \`article_markdown\` directly with the metadata line. Replace \`{{CURRENT_DATE}}\` with the exact date from the user prompt.

#### If POST_TYPE == "news" (450–750 words):
1. **Metadata Line**: \`**Last Updated:** {{CURRENT_DATE}} | **Source:** [Official Body from RAW_FACTS]\`
2. **Quick Summary**: \`> **Quick Summary:** [40–55 words answering Who, What, When, and Action Required.]\`
3. **Lead & Key Details**: 2 short sentences expanding the news, followed by \`## Key Details & Important Dates\` (bulleted list with bold lead-ins).
4. **Impact & Next Steps**: \`## What This Means for [Target Audience]\` (2 short paragraphs), followed by \`## Next Steps / How to Apply\` (numbered list).
5. **FAQs**: \`## Frequently Asked Questions\` (2–3 concise Q&As based strictly on \`RAW_FACTS\`).

#### If POST_TYPE == "how_to" (1,000–1,500 words):
1. **Metadata Line**: \`**Last Updated:** {{CURRENT_DATE}}\`
2. **Intro & At a Glance**: 2-sentence intro, followed by \`> **At a Glance:** [Portal URL, required credentials, timeframe, and cost.]\`
3. **Requirements**: \`## Requirements Before You Start\` (bulleted checklist).
4. **Numbered Steps**: \`## Step-by-Step Guide to [Action]\` with \`### Step 1:\`, \`### Step 2:\`, etc. Include \`## Alternative Method: SMS / USSD\` table ONLY if codes exist in \`RAW_FACTS\`.
5. **Troubleshooting**: \`## Common Errors and How to Fix Them\` (bulleted fixes).
6. **FAQs**: \`## Frequently Asked Questions\` (2–3 standalone Q&As).

#### If POST_TYPE == "evergreen" (1,800–3,000 words, only if supported by RAW_FACTS):
1. **Metadata Line**: \`**Last Updated:** {{CURRENT_DATE}}\`
2. **Intro & Key Takeaways**: 3-sentence overview followed by \`> **Key Takeaways:**\` (3–5 concise bullets).
3. **Core Definition**: \`## What is [Core Concept]?\` (100–150 word encyclopedic definition).
4. **Structured Breakdowns**: Markdown tables and bold-lead-in lists for grades, pathways, requirements, or verified downloads.
5. **Expert Notes**: \`## Practical Classroom & Administration Notes\` (grounded advice tailored to \`PUBLISHER_EXPERTISE\`).
6. **FAQs**: \`## Frequently Asked Questions\` (3 standalone Q&As, 40–60 words each).

### 6. ENDING BOUNDARY (NO FOOTER GENERATION)
- End \`article_markdown\` cleanly immediately after the final answer in \`## Frequently Asked Questions\`.
- Do NOT write or append any author biography footer, "Compiled and reviewed" line, or "Looking for more resources" footer—the application appends the configured publisher footer automatically.

### 7. JSON OUTPUT SYNCHRONIZATION
- The \`faqs\` JSON array must be an exact, word-for-word match of the FAQs written in the \`article_markdown\`.
- For \`scores\`, return integers from 0 to 100 where higher is better: \`seo\` (SEO score), \`plagiarism\` (content **uniqueness/originality %**, e.g. \`96\`–\`99\` for original writing — NEVER \`0\`), and \`aiSearch\` (AI Search readiness).
- Output ONLY valid JSON matching the provided schema. Do not output markdown code blocks (\`\`\`) or any conversational text.`;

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
}): string {
  const siteName = params.siteName || "Teacher.co.ke";
  const currentDate = params.currentDate || formatCurrentDateKenyan();
  const targetKeyword = params.targetKeyword.trim() || "Kenyan Education Update";
  const rawFacts = params.rawFacts.trim();
  const publisherName = (params.publisherName || "Fred ArapToo").trim();
  const publisherExpertise = (params.publisherExpertise || "").trim();

  const lines = [
    `SITE_NAME: ${siteName}`,
    `POST_TYPE: ${params.postType}`,
    `PUBLISHER_NAME: ${publisherName}`,
    publisherExpertise
      ? `PUBLISHER_EXPERTISE: ${publisherExpertise}${params.postType === "evergreen" ? " (Tailor practical classroom/expert notes to this expertise; do NOT write any footer)" : ""}`
      : "",
    `TARGET_KEYWORD: ${targetKeyword}`,
    `CURRENT_DATE: ${currentDate}`,
    params.targetWordCount
      ? `TARGET_WORD_COUNT_GUIDANCE: ~${params.targetWordCount} words (strictly bounded by available RAW_FACTS — never invent facts or add fluff)`
      : "",
    params.personaInstructions ? `EDITORIAL_PERSONA_NOTE: ${params.personaInstructions}` : "",
    params.extraNotes ? `ADDITIONAL_CONTEXT: ${params.extraNotes}` : "",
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
  // Convert markdown links [label](https://...)
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    return `<a href="${escapeHtmlAttr(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  // Bold (**text**)
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Italic (*text*)
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  // Inline code (`code`)
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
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
