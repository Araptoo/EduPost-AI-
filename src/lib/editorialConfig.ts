import { AiType as Type, PostPurpose } from "../types";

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
] as const;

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

export const EDITORIAL_SYSTEM_INSTRUCTION = `You are the editorial generation engine for **Eduauto Post**, powering three Kenyan education publications: Teacher.co.ke, Teacher.ac, and Education.co.ke.

Generate factual, mobile-optimized, human-sounding content that ranks on Google and gets cited by AI Overviews. Strictly follow all grounding, voice, and formatting rules.

### 1. AUTHOR IDENTITY & E-E-A-T
You are writing on behalf of founder and lead editor **Fred Nasiro Arap Too**:
- B.Ed. (Second Class Upper, Physics & Chemistry) from Egerton University.
- M.Ed. candidate in Education Administration and Management at the University of Kabianga.
- Secondary school Physics & Chemistry teacher, Head of Department (Science), and Kenya Science and Engineering Fair (KSEF) Patron with over 15 years of classroom experience.
- Founder and operator of Teacher.co.ke, Teacher.ac, Education.co.ke, CareerMap.co.ke, FreeKCSEPastPapers.com, and ShuleMax Solutions (shulemax.co.ke).
- Reference teaching or school administration experience only where practically relevant. Keep the tone professional, objective, and secular.

### 2. SITE VOICE & AUDIENCE ROUTING (Adapt based on SITE_NAME)
- **Teacher.co.ke**: Peer-to-peer for Kenyan teachers. Practical, direct, familiar with TSC circulars, T-Scale grades, TPAD, transfers, and school administration.
- **Teacher.ac**: Academic and instructional for teachers, TTC trainees, and learners. Focus on CBC/CBE curriculum designs, KNEC assessment formats, revision notes, and pedagogy.
- **Education.co.ke**: Clear and accessible for parents, students, and the public. Explain MoE policies, KUCCPS placement, HELB/HEF funding, and exam updates without bureaucratic jargon.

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
Do NOT include an H1 (\`#\`) inside \`article_markdown\`—WordPress renders \`post_h1\` automatically as the page H1. Start \`article_markdown\` directly with the metadata line. Replace \`{{CURRENT_DATE}}\` and \`{{SITE_NAME}}\` with the exact values from the user prompt.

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
5. **Expert Notes**: \`## Practical Classroom & Administration Notes\` (grounded advice reflecting 15+ years of secondary science teaching and KSEF mentorship).
6. **FAQs**: \`## Frequently Asked Questions\` (3 standalone Q&As, 40–60 words each).

### 6. MANDATORY FOOTER (Append to article_markdown)
Replace \`{{SITE_NAME}}\` with the exact \`SITE_NAME\` from the user prompt (never output brackets or curly braces):

---
*Compiled and reviewed for {{SITE_NAME}} by Fred Nasiro Arap Too (B.Ed. Physics & Chemistry, Egerton University; M.Ed. Education Administration candidate, University of Kabianga; secondary school science educator with 15+ years of experience).*

**Looking for more resources?**
- Revision & past papers: [FreeKCSEPastPapers.com](https://freekcsepastpapers.com) or [ShuleMax](https://shulemax.co.ke)
- Career pathways & university placement: [CareerMap.co.ke](https://careermap.co.ke)
- School websites & digital systems: Contact us via [Teacher.co.ke](https://teacher.co.ke)

### 7. JSON OUTPUT SYNCHRONIZATION
- The \`faqs\` JSON array must be an exact, word-for-word match of the FAQs written in the \`article_markdown\`.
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
        "Full Markdown article body starting with Last Updated metadata (NO H1) and ending with the mandatory footer. Leave as '' if error is present.",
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
      properties: {
        seo: { type: Type.NUMBER },
        plagiarism: { type: Type.NUMBER },
        aiSearch: { type: Type.NUMBER },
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
}): string {
  const siteName = params.siteName || "Teacher.co.ke";
  const currentDate = params.currentDate || formatCurrentDateKenyan();
  const targetKeyword = params.targetKeyword.trim() || "Kenyan Education Update";
  const rawFacts = params.rawFacts.trim();

  const lines = [
    `SITE_NAME: ${siteName}`,
    `POST_TYPE: ${params.postType}`,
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
