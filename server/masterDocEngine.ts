import crypto from "crypto";
import * as he from "he";
import { GoogleGenAI, Type } from "@google/genai";
import {
  DiagramLibraryEntry,
  FaqItem,
  HybridDiagramType,
  MasterDocDiagram,
  MasterDocEndMatter,
  MasterDocExercise,
  MasterDocJson,
  MasterDocSection,
  MasterDocWorkedExample,
  NotesGenerationUnitResult,
  NotesMediaPlacement,
  PreflightLintIssue,
  PreflightLintReport,
} from "../src/types";
import { resolveDesignTheme } from "../src/lib/designThemes";
import { selectTwoTierGeminiModel } from "../src/lib/aiOptimization";
import {
  buildFigureBlockHtml,
  generateSingleCustomDiagram,
} from "./originalDiagramEngine";
import {
  incrementDiagramLibraryUsage,
  libraryEntryToPlacement,
  readDiagramLibrary,
} from "./diagramLibrary";
import { recordServerAiUsage } from "./aiUsageLedger";
import { GeminiKeyTier, generateContentWithWaterfall, resolveGeminiKeyConfig } from "./geminiWaterfall";
import {
  checkFluffRatio,
  runAutomatedQaGate,
} from "../src/lib/qaSanitizer";

function inferDominantStrandNumber(rawCode: string | undefined, rawTitle: string | undefined, html: string): string {
  const counts = new Map<string, number>();
  for (const hm of html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)) {
    const plain = stripHtmlPlain(hm[1]);
    const cm = plain.match(/^(\d+)\.\d+/);
    if (cm && cm[1] !== "0") {
      counts.set(cm[1], (counts.get(cm[1]) || 0) + 1);
    }
  }
  let dominant = "";
  let best = 0;
  for (const [k, v] of counts.entries()) {
    if (v > best) {
      best = v;
      dominant = k;
    }
  }
  if (dominant) return dominant;

  const combined = String(rawCode || rawTitle || "").trim();
  const normalized = combined.replace(/\b10\.0\b/g, "1.0").replace(/\b20\.0\b/g, "2.0");
  const m = normalized.match(/\b(\d+)\.\d+/) || normalized.match(/\b(\d+)\b/);
  if (m && m[1] !== "0") return m[1];
  return "1";
}

function safeParseJsonLoose(text: string): any {
  const cleaned = String(text || "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned) return {};
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("Could not parse JSON response.");
  }
}

function mergeTailOverlap(existingHtml: string, tailHtml: string): string {
  const left = String(existingHtml || "").trim();
  const right = String(tailHtml || "").trim();
  if (!left) return right;
  if (!right) return left;
  const maxCheck = Math.min(280, left.length, right.length);
  for (let len = maxCheck; len >= 24; len--) {
    const suffix = left.slice(-len).replace(/\s+/g, " ").trim().toLowerCase();
    const prefix = right.slice(0, len).replace(/\s+/g, " ").trim().toLowerCase();
    if (suffix && suffix === prefix) {
      return `${left}${right.slice(len)}`.trim();
    }
  }
  return `${left} ${right}`.trim();
}

function insertFigureBeforeExercises(bodyHtml: string, figHtml: string): string {
  const exerciseMatch = bodyHtml.match(
    /<h[34]\b[^>]*>[^<]*(?:self-?check|practice\s+exercise|quick\s+check|review\s+questions|assessment\s+task)[\s\S]*?<\/h[34]>/i
  );
  if (exerciseMatch && typeof exerciseMatch.index === "number") {
    return `${bodyHtml.slice(0, exerciseMatch.index).trim()}\n\n${figHtml}\n\n${bodyHtml.slice(exerciseMatch.index).trim()}`;
  }
  const firstPEnd = bodyHtml.search(/<\/p>/i);
  if (firstPEnd !== -1) {
    const splitAt = firstPEnd + 4;
    return `${bodyHtml.slice(0, splitAt)}\n\n${figHtml}\n\n${bodyHtml.slice(splitAt).trim()}`;
  }
  return `${bodyHtml}\n\n${figHtml}`;
}

function stripHtmlPlain(html: string): string {
  return he
    .decode(
      String(html || "")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|h[1-6]|li|div|tr)>/gi, "\n")
        .replace(/<[^>]+>/g, " ")
    )
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeHtml(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function extractTagContent(html: string, re: RegExp): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    out.push(m[0]);
  }
  return out;
}

function parseFigureMetadataFromHtml(
  figHtml: string,
  mediaPlacements: NotesMediaPlacement[] = []
): MasterDocDiagram {
  const mediaIdMatch = figHtml.match(/data-media-id\s*=\s*["']([^"']+)["']/i);
  const typeMatch = figHtml.match(/data-diagram-type\s*=\s*["']([^"']+)["']/i);
  const imgSrcMatch = figHtml.match(/<img\b[^>]*src\s*=\s*["']([^"']+)["']/i);
  const altMatch = figHtml.match(/<img\b[^>]*alt\s*=\s*["']([^"']+)["']/i);
  const capMatch = figHtml.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
  const strongMatch = capMatch?.[1]?.match(/<strong\b[^>]*>([\s\S]*?)<\/strong>/i);

  const imgSrc = imgSrcMatch?.[1] ? he.decode(imgSrcMatch[1]) : "";
  const mediaId = mediaIdMatch?.[1] || `fig_${crypto.randomBytes(3).toString("hex")}`;
  const matchedPlacement = mediaPlacements.find(
    (mp) =>
      mp.mediaId === mediaId ||
      (imgSrc && (mp.pngUrl === imgSrc || mp.url === imgSrc || mp.wpMediaUrl === imgSrc))
  );

  const stepsMatches = Array.from(
    figHtml.matchAll(/<ol\b[^>]*diagram-steps[^>]*>([\s\S]*?)<\/ol>/gi)
  );
  const steps: string[] = [];
  if (stepsMatches[0]?.[1]) {
    for (const li of stepsMatches[0][1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const txt = stripHtmlPlain(li[1]);
      if (txt) steps.push(txt);
    }
  }

  const kpMatch = figHtml.match(/<div\b[^>]*diagram-key-point[^>]*>([\s\S]*?)<\/div>/i);
  const rawKp = kpMatch?.[1] ? stripHtmlPlain(kpMatch[1]).replace(/^Key\s*point\s*:\s*/i, "").trim() : "";

  const fullCaption = capMatch?.[1] ? stripHtmlPlain(capMatch[1]) : "";
  const titleFromStrong = strongMatch?.[1] ? stripHtmlPlain(strongMatch[1]) : "";

  return {
    id: mediaId,
    anchorId: matchedPlacement?.anchorId || `DIAGRAM_${mediaId.toUpperCase()}`,
    diagramType: (matchedPlacement?.diagramType || typeMatch?.[1] || "flowchart") as HybridDiagramType,
    title: matchedPlacement?.title || titleFromStrong || fullCaption || "Curriculum Diagram",
    caption: matchedPlacement?.caption || fullCaption || "Educational Diagram",
    altText: matchedPlacement?.altText || (altMatch?.[1] ? he.decode(altMatch[1]) : fullCaption),
    steps: matchedPlacement?.steps?.length ? matchedPlacement.steps : steps,
    keyPoint: matchedPlacement?.keyPoint || rawKp,
    imagePrompt: matchedPlacement?.imagePrompt,
    pngUrl: matchedPlacement?.pngUrl || imgSrc || matchedPlacement?.url,
    svgUrl: matchedPlacement?.svgUrl,
    sourceType: matchedPlacement?.sourceType || "original_svg",
    reusedFromLibrary: matchedPlacement?.reusedFromLibrary,
  };
}

function extractWorkedExamplesFromHtml(sectionHtml: string): MasterDocWorkedExample[] {
  const examples: MasterDocWorkedExample[] = [];
  const blockMatches = Array.from(
    sectionHtml.matchAll(
      /(?:<div\b[^>]*class=["'][^"']*worked-example[^"']*["'][^>]*>[\s\S]*?<\/div>|<p\b[^>]*>\s*(?:<strong>)?\s*Worked\s+Example\s*(\d+)?\s*(?:\[?(Easy|Moderate|Challenging)\]?)?[\s\S]*?<\/p>(?:\s*(?:<p\b[^>]*>[\s\S]*?<\/p>|<ol\b[^>]*>[\s\S]*?<\/ol>|<ul\b[^>]*>[\s\S]*?<\/ul>)){0,4})/gi
    )
  );

  blockMatches.forEach((m, idx) => {
    const full = m[0];
    const numMatch = full.match(/Worked\s+Example\s*(\d+)/i);
    const diffMatch = full.match(/\b(Easy|Moderate|Challenging)\b/i);
    const plain = stripHtmlPlain(full);
    examples.push({
      id: `we_${idx + 1}`,
      number: numMatch?.[1] ? parseInt(numMatch[1], 10) : idx + 1,
      difficulty: (diffMatch?.[1]
        ? diffMatch[1].charAt(0).toUpperCase() + diffMatch[1].slice(1).toLowerCase()
        : idx === 0
        ? "Easy"
        : idx === 1
        ? "Moderate"
        : "Challenging") as "Easy" | "Moderate" | "Challenging",
      problem: plain.split("\n")[0] || plain.slice(0, 180),
      solutionHtml: full,
    });
  });

  return examples;
}

function extractExercisesFromHtml(sectionHtml: string): MasterDocExercise[] {
  const exercises: MasterDocExercise[] = [];
  const exerciseBlockMatch = sectionHtml.match(
    /(?:<h[34]\b[^>]*>[^<]*(?:Self-?Check|Practice\s+Exercise|Activity|Check\s+Your\s+Progress)[^<]*<\/h[34]>[\s\S]*?)(?=<h[23]\b|$)/i
  );
  if (!exerciseBlockMatch) return exercises;

  const block = exerciseBlockMatch[0];
  const liItems = Array.from(block.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi));
  liItems.forEach((li, idx) => {
    const inner = li[1].trim();
    const marksMatch = inner.match(/\((\d+)\s*marks?\)/i);
    const ansSplit = inner.split(/<strong>\s*(?:Answer|Marking\s*Point[s]?|Solution)\s*:?\s*<\/strong>/i);
    exercises.push({
      id: `ex_${idx + 1}`,
      number: idx + 1,
      questionHtml: ansSplit[0]?.trim() || inner,
      answerHtml: ansSplit[1]?.trim() || "",
      marks: marksMatch?.[1] ? parseInt(marksMatch[1], 10) : 2,
      difficulty: idx === 0 ? "Easy" : idx < 3 ? "Moderate" : "Challenging",
      cognitiveLevel: idx === 0 ? "Remember" : idx < 3 ? "Apply" : "Analyze",
    });
  });
  return exercises;
}

export function buildMasterDocFromUnit(params: {
  unit: NotesGenerationUnitResult;
  level: string;
  subject: string;
  siteName: string;
  term?: string;
}): MasterDocJson {
  const { unit, level, subject, siteName, term = "Term 1–3" } = params;
  const rawHtml = String(unit.contentHtml || "");
  const cleanHtml = rawHtml
    .replace(/<nav\b[^>]*class=["'][^"']*lesson-navigation[^"']*["'][^>]*>[\s\S]*?<\/nav>/gi, "")
    .replace(/<div\b[^>]*class=["'][^"']*eduauto-author[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, "")
    .trim();

  const strandNumber = inferDominantStrandNumber(unit.strandCode, unit.canonicalStrandTitle, cleanHtml);

  // Split HTML cleanly by top-level <h2> blocks
  const h2Matches = Array.from(cleanHtml.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi));
  const sections: MasterDocSection[] = [];
  const end_matter: MasterDocEndMatter = {
    summaryHtml: "",
    checklistHtml: "",
    glossaryHtml: "",
    mixedExamHtml: "",
    faqs: Array.isArray(unit.faqs) ? [...unit.faqs] : [],
  };

  if (h2Matches.length === 0) {
    const figs = extractTagContent(cleanHtml, /<figure\b[\s\S]*?<\/figure>/gi).map((f) =>
      parseFigureMetadataFromHtml(f, unit.mediaPlacements)
    );
    sections.push({
      id: `sec_1`,
      code: unit.subStrandCode || `${strandNumber}.1`,
      heading: unit.title || "Curriculum Study Guide",
      bodyHtml: cleanHtml,
      tablesHtml: extractTagContent(cleanHtml, /<table\b[\s\S]*?<\/table>/gi),
      worked_examples: extractWorkedExamplesFromHtml(cleanHtml),
      diagrams: figs,
      exercises: extractExercisesFromHtml(cleanHtml),
    });
  } else {
    // Capture any lead-in before first <h2>
    const leadIn = cleanHtml.slice(0, h2Matches[0].index ?? 0).trim();
    for (let i = 0; i < h2Matches.length; i++) {
      const hm = h2Matches[i];
      const startIdx = (hm.index ?? 0) + hm[0].length;
      const endIdx = i + 1 < h2Matches.length ? h2Matches[i + 1].index ?? cleanHtml.length : cleanHtml.length;
      const headingPlain = stripHtmlPlain(hm[1]);
      const sectionBodyRaw =
        i === 0 && leadIn ? `${leadIn}\n${cleanHtml.slice(startIdx, endIdx).trim()}` : cleanHtml.slice(startIdx, endIdx).trim();

      const lowerH = headingPlain.toLowerCase();
      if (/looking for more resources/i.test(lowerH)) continue;

      if (/end-of-strand\s+summary|strand\s+summary|chapter\s+summary/i.test(lowerH)) {
        end_matter.summaryHtml = `<h2>${escapeHtml(headingPlain)}</h2>\n${sectionBodyRaw}`;
        continue;
      }
      if (/revision\s+checklist/i.test(lowerH)) {
        end_matter.checklistHtml = `<h2>${escapeHtml(headingPlain)}</h2>\n${sectionBodyRaw}`;
        continue;
      }
      if (/glossary|key\s+terms/i.test(lowerH)) {
        end_matter.glossaryHtml = `<h2>${escapeHtml(headingPlain)}</h2>\n${sectionBodyRaw}`;
        continue;
      }
      if (/mixed\s+exam|competency-based\s+assessment|end-of-strand\s+assessment/i.test(lowerH)) {
        end_matter.mixedExamHtml = `<h2>${escapeHtml(headingPlain)}</h2>\n${sectionBodyRaw}`;
        continue;
      }

      const codeM = headingPlain.match(/^(\d+(?:\.\d+)*)\b/);
      const code = codeM?.[1] || `${strandNumber}.${i + 1}`;
      const figs = extractTagContent(sectionBodyRaw, /<figure\b[\s\S]*?<\/figure>/gi).map((f) =>
        parseFigureMetadataFromHtml(f, unit.mediaPlacements)
      );
      const isParentOverview =
        /^\d+\.\d+$/.test(code) &&
        h2Matches.some((other) => stripHtmlPlain(other[1]).startsWith(`${code}.`));

      sections.push({
        id: `sec_${i + 1}_${code.replace(/\./g, "_")}`,
        code,
        heading: headingPlain,
        isParentOverview,
        bodyHtml: sectionBodyRaw,
        tablesHtml: extractTagContent(sectionBodyRaw, /<table\b[\s\S]*?<\/table>/gi),
        worked_examples: extractWorkedExamplesFromHtml(sectionBodyRaw),
        diagrams: figs,
        exercises: extractExercisesFromHtml(sectionBodyRaw),
      });
    }
  }

  const initialMaster: MasterDocJson = {
    metadata: {
      level,
      subject,
      strandNumber,
      strandTitle: unit.canonicalStrandTitle || unit.strandTitle || "Core Curriculum",
      subStrandCode: unit.subStrandCode,
      unitTitle: unit.title,
      term,
      siteName,
    },
    sections,
    end_matter,
    version_history: [],
  };

  initialMaster.version_history.push({
    versionId: `v1_${Date.now()}`,
    label: "v1 — Initial Generation",
    createdAt: Date.now(),
    sections: JSON.parse(JSON.stringify(sections)),
    end_matter: JSON.parse(JSON.stringify(end_matter)),
  });

  return initialMaster;
}

export function snapshotMasterDocVersion(masterDoc: MasterDocJson, label: string): MasterDocJson {
  const nextNum = (masterDoc.version_history?.length || 0) + 1;
  const snapshot = {
    versionId: `v${nextNum}_${Date.now()}`,
    label: `v${nextNum} — ${label}`,
    createdAt: Date.now(),
    sections: JSON.parse(JSON.stringify(masterDoc.sections)),
    end_matter: JSON.parse(JSON.stringify(masterDoc.end_matter)),
  };
  return {
    ...masterDoc,
    version_history: [snapshot, ...(masterDoc.version_history || [])].slice(0, 15),
  };
}

export function restoreMasterDocVersion(masterDoc: MasterDocJson, versionId: string): MasterDocJson {
  const snap = (masterDoc.version_history || []).find((v) => v.versionId === versionId);
  if (!snap) {
    throw new Error("Requested version snapshot was not found.");
  }
  const withCurrentSaved = snapshotMasterDocVersion(masterDoc, `Before restoring ${snap.label}`);
  return {
    ...withCurrentSaved,
    sections: JSON.parse(JSON.stringify(snap.sections)),
    end_matter: JSON.parse(JSON.stringify(snap.end_matter)),
  };
}

export function renderMasterDocToHtml(
  masterDoc: MasterDocJson,
  options?: { includeAnswers?: boolean; preserveExistingFooterHtml?: string }
): string {
  const includeAnswers = options?.includeAnswers !== false;
  const sectionHtmlList = masterDoc.sections.map((sec) => {
    let body = sec.bodyHtml || "";
    if (!includeAnswers) {
      // Strip inline answer blocks from exercises if generating Questions-Only view
      body = body.replace(
        /<div\b[^>]*class=["'][^"']*(?:answer-key|marking-scheme)[^"']*["'][^>]*>[\s\S]*?<\/div>/gi,
        ""
      );
      body = body.replace(
        /<strong>\s*(?:Answer|Marking\s*Point[s]?|Solution)\s*:?\s*<\/strong>[\s\S]*?(?=<\/li>|<\/p>|<\/div>)/gi,
        ""
      );
    }
    const hasHeading = new RegExp(`^\\s*<h2\\b`, "i").test(body);
    return hasHeading ? body : `<h2>${escapeHtml(sec.heading)}</h2>\n${body}`;
  });

  const endParts = [
    masterDoc.end_matter.summaryHtml,
    masterDoc.end_matter.checklistHtml,
    masterDoc.end_matter.glossaryHtml,
    masterDoc.end_matter.mixedExamHtml,
  ].filter(Boolean);

  let combined = [...sectionHtmlList, ...endParts].join("\n\n").trim();

  if (options?.preserveExistingFooterHtml) {
    const navMatch = options.preserveExistingFooterHtml.match(
      /(<nav\b[^>]*class=["'][^"']*lesson-navigation[^"']*["'][^>]*>[\s\S]*?<\/nav>[\s\S]*)$/i
    );
    if (navMatch?.[1]) {
      combined = `${combined}\n\n${navMatch[1].trim()}`;
    }
  }
  return combined.trim();
}

/**
 * Zero-Token Multi-Format Re-Exporter: TTS Narration Script (.txt / .md)
 * Strips HTML, complex Markdown, tables, emojis, and web-only footers into smooth spoken prose.
 */
export function renderTtsNarrationScript(
  masterDoc: MasterDocJson,
  format: "txt" | "md" = "txt"
): string {
  const cleanSpeakable = (rawHtml: string): string => {
    // Convert tables cleanly into readable summary sentences
    let processed = String(rawHtml || "").replace(
      /<table\b[^>]*>([\s\S]*?)<\/table>/gi,
      (_m, tableInner: string) => {
        const rows = Array.from(tableInner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi));
        if (rows.length === 0) return "";
        const headers = Array.from(rows[0][1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)).map((c) =>
          stripHtmlPlain(c[1])
        );
        const spokenRows: string[] = [];
        for (let r = 1; r < rows.length; r++) {
          const cells = Array.from(rows[r][1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)).map((c) =>
            stripHtmlPlain(c[1])
          );
          const paired = cells
            .map((val, cIdx) => (headers[cIdx] ? `${headers[cIdx]}: ${val}` : val))
            .filter(Boolean)
            .join(", ");
          if (paired) spokenRows.push(`${paired}.`);
        }
        return spokenRows.length > 0 ? `\nKey comparison notes: ${spokenRows.join(" ")}\n` : "";
      }
    );

    // Strip figures & keep spoken caption + steps + key point smoothly
    processed = processed.replace(/<figure\b[^>]*>([\s\S]*?)<\/figure>/gi, (_m, figInner: string) => {
      const cap = figInner.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i)?.[1];
      const kp = figInner.match(/<div\b[^>]*diagram-key-point[^>]*>([\s\S]*?)<\/div>/i)?.[1];
      const parts = [
        cap ? `Diagram explanation: ${stripHtmlPlain(cap)}.` : "",
        kp ? `${stripHtmlPlain(kp)}.` : "",
      ].filter(Boolean);
      return parts.length > 0 ? `\n${parts.join(" ")}\n` : "";
    });

    processed = processed
      .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, "")
      .replace(/<div\b[^>]*class=["'][^"']*eduauto-author[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, "")
      .replace(/<sup\b[^>]*>(.*?)<\/sup>/gi, " to the power $1 ")
      .replace(/<sub\b[^>]*>(.*?)<\/sub>/gi, "$1")
      .replace(/<\/(?:h2|h3|h4|p|li|div|blockquote)>/gi, ".\n")
      .replace(/<[^>]+>/g, " ");

    return he
      .decode(processed)
      .replace(/[\u{1F300}-\u{1FAFF}]/gu, "") // remove emojis for TTS clarity
      .replace(/\[\[[^\]]+\]\]/g, "")
      .replace(/\*\*|__|`|#{1,6}\s*/g, "")
      .replace(/•/g, "")
      .replace(/\.\s*\./g, ".")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  };

  const lines: string[] = [];
  const headerTitle = `${masterDoc.metadata.level} ${masterDoc.metadata.subject}: ${masterDoc.metadata.unitTitle}`;
  lines.push(format === "md" ? `# ${headerTitle}` : headerTitle);
  lines.push(`${masterDoc.metadata.strandTitle}. Audio Narration Script.`);
  lines.push("");

  for (const sec of masterDoc.sections) {
    lines.push(format === "md" ? `## ${sec.heading}` : `Section: ${sec.heading}.`);
    const plainBody = cleanSpeakable(sec.bodyHtml.replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/i, ""));
    if (plainBody) lines.push(plainBody);
    lines.push("");
  }

  if (masterDoc.end_matter.summaryHtml) {
    lines.push(format === "md" ? `## End of Strand Summary` : `End of Strand Summary.`);
    lines.push(cleanSpeakable(masterDoc.end_matter.summaryHtml.replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/i, "")));
    lines.push("");
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Zero-Token Print-Ready Study Guide HTML (supports clean browser Print -> Save as PDF).
 */
export function renderPrintableStudyGuideHtml(
  masterDoc: MasterDocJson,
  designTheme = "savanna_spark"
): string {
  const theme = resolveDesignTheme(designTheme, masterDoc.metadata.level, masterDoc.metadata.subject);
  const bodyHtml = renderMasterDocToHtml(masterDoc, { includeAnswers: true });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(masterDoc.metadata.unitTitle)}</title>
<style>
  @page { size: A4; margin: 25.4mm; }
  body { font-family: ${theme.fonts.body || "Calibri"}, Arial, sans-serif; color: #0F172A; line-height: 1.55; max-width: 820px; margin: 0 auto; padding: 24px; }
  .cover-banner { background: ${theme.colors.primary}; color: #FFFFFF; padding: 18px 22px; border-radius: 10px; border-bottom: 5px solid ${theme.colors.accent}; margin-bottom: 18px; }
  .cover-banner h1 { margin: 4px 0 6px; font-size: 24px; }
  .cover-meta { font-size: 13px; opacity: 0.92; }
  h2 { color: ${theme.colors.primary}; border-bottom: 2px solid ${theme.colors.accent}; padding-bottom: 4px; margin-top: 24px; page-break-after: avoid; }
  h3 { color: ${theme.colors.primary}; border-left: 4px solid ${theme.colors.accent}; padding-left: 10px; margin-top: 16px; page-break-after: avoid; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 14px; page-break-inside: avoid; }
  th { background: ${theme.colors.primary}; color: #FFFFFF; text-align: left; padding: 8px 10px; border: 1px solid #CBD5E1; }
  td { padding: 8px 10px; border: 1px solid #CBD5E1; vertical-align: top; }
  tr:nth-child(even) td { background: ${theme.colors.tint}; }
  figure { margin: 16px 0; padding: 12px; border: 1px solid #CBD5E1; border-radius: 8px; page-break-inside: avoid; text-align: center; }
  figure img { max-width: 100%; height: auto; display: block; margin: 0 auto 8px; }
  figcaption { font-size: 13px; color: #334155; margin-bottom: 6px; }
  ol.diagram-steps { text-align: left; font-size: 13px; margin: 8px 0 6px 20px; }
  .diagram-key-point { text-align: left; background: #FEF9C3; border-left: 4px solid #F59E0B; padding: 8px 12px; font-size: 13px; border-radius: 4px; }
  details.teacher-lesson-addon, .teacher-lesson-addon { margin: 14px 0; padding: 10px 14px; background: #EEF2FF; border-left: 4px solid #4F46E5; border-radius: 6px; font-size: 14px; }
  details.teacher-lesson-addon summary { font-weight: 700; color: #3730A3; cursor: pointer; }
  .diagram-fallback-box { margin: 14px 0; padding: 10px 14px; background: #F8FAFC; border: 1px dashed #94A3B8; border-radius: 6px; font-size: 13px; color: #334155; }
  @media print { body { padding: 0; } .no-print { display: none !important; } }
</style>
</head>
<body>
  <div class="cover-banner">
    <div class="cover-meta">${escapeHtml(masterDoc.metadata.siteName)} • ${escapeHtml(masterDoc.metadata.level)} ${escapeHtml(masterDoc.metadata.subject)} • ${escapeHtml(masterDoc.metadata.strandTitle)}</div>
    <h1>${escapeHtml(masterDoc.metadata.unitTitle)}</h1>
  </div>
  ${bodyHtml}
</body>
</html>`;
}

/**
 * Local Preflight Linter & Basic Arithmetic Verifier ($0.00 LLM tokens).
 * Detects truncated sentences, unreplaced [[...]] placeholders, HTML entity leaks,
 * duplicate parent overviews, non-sequential worked examples, THEME: leaks,
 * strand numbering mismatches, and obvious arithmetic errors in Worked Examples.
 */
export function runLocalPreflightLinter(params: {
  unit: NotesGenerationUnitResult;
  masterDoc?: MasterDocJson;
}): PreflightLintReport {
  const issues: PreflightLintIssue[] = [];
  const doc = params.masterDoc || params.unit.masterDoc;
  const html = doc ? renderMasterDocToHtml(doc) : String(params.unit.contentHtml || "");
  const plainAll = stripHtmlPlain(html);

  const pushIssue = (issue: Omit<PreflightLintIssue, "id">) => {
    issues.push({
      id: `lint_${issues.length + 1}_${issue.category}`,
      ...issue,
    });
  };

  // 1. Unreplaced [[...]] and [VISUAL_...] anchors
  const anchorLeaks =
    html.match(/\[\[\s*(?:FIGURE|FIG|DIAGRAM|CHART|IMG)[A-Z0-9_.\-: ]*\s*\]\]|\[VISUAL_(?:TEMPLATE|IMG):[^\]]*\]/gi) || [];
  if (anchorLeaks.length > 0) {
    pushIssue({
      severity: "error",
      category: "unreplaced_anchor",
      message: `${anchorLeaks.length} unreplaced visual placeholder tag(s) found (${anchorLeaks.slice(0, 2).join(", ")}).`,
      autoRepairable: true,
    });
  }

  // 1b. Curriculum Design Fluff Ratio & QA Hygiene check
  const fluffCheck = checkFluffRatio(html);
  if (!fluffCheck.passed) {
    pushIssue({
      severity: "warning",
      category: "qa_hygiene",
      message: `Detected Curriculum Design administrative boilerplate (${fluffCheck.fluffMatches.slice(0, 4).join(", ")}).`,
      autoRepairable: true,
    });
  }

  // 2. HTML entity leaks (&amp;amp;, literal &sup2; in plain text, etc.)
  if (/&amp;(?:amp|lt|gt|quot|apos);|&(?:sup[234]|rarr|minus|times);/i.test(html)) {
    pushIssue({
      severity: "warning",
      category: "entity_leak",
      message: "Double-escaped or raw HTML entities detected (&amp;... / &sup...).",
      autoRepairable: true,
    });
  }

  // 3. Internal metadata / PDF artifact leaks ("THEME:", "Next: Sub-strand", "| Page 40")
  if (
    /\bTHEME\s*:\s*(?:Savanna|Aqua|Emerald|Sunset)/i.test(plainAll) ||
    /\bNext\s*:\s*Sub-?strand\b/i.test(plainAll) ||
    /\|\s*Page\s+\d+\b/i.test(plainAll) ||
    /Download\s+this\s+and\s+other\s+FREE/i.test(plainAll)
  ) {
    pushIssue({
      severity: "error",
      category: "metadata_leak",
      message: "Internal prompt metadata or PDF page-header artifact leaked into document body.",
      autoRepairable: true,
    });
  }

  // 4. Strand numbering mismatch (e.g., 1.0.0 inside Strand 2.0)
  const expectedMajor = inferDominantStrandNumber(
    params.unit.strandCode || doc?.metadata?.strandNumber,
    params.unit.canonicalStrandTitle || doc?.metadata?.strandTitle,
    html
  );
  if (expectedMajor && expectedMajor !== "1" && /\b1\.0\.0\s+Introduction/i.test(plainAll)) {
    pushIssue({
      severity: "error",
      category: "numbering_mismatch",
      message: `Intro heading uses 1.0.0 inside Strand ${expectedMajor}.0.`,
      autoRepairable: true,
    });
  }

  // 5. Unbalanced block HTML tags check
  for (const tag of ["table", "ul", "ol"]) {
    const opens = (html.match(new RegExp(`<${tag}\\b`, "gi")) || []).length;
    const closes = (html.match(new RegExp(`</${tag}>`, "gi")) || []).length;
    if (opens !== closes) {
      pushIssue({
        severity: "warning",
        category: "html_structure",
        message: `Unbalanced <${tag}> tags detected (${opens} opened vs ${closes} closed).`,
        autoRepairable: false,
      });
    }
  }

  // 6. Per-section checks (truncation, duplicate parent overview, duplicate headings, worked example seq, diagram hygiene, arithmetic)
  const sections = doc?.sections || [];
  let prevHeadingKey = "";
  let activeWeSubStrand = "";
  let expectedWeCounter = 0;
  for (const sec of sections) {
    const headingKey = sec.heading.toLowerCase().replace(/\s+/g, " ").trim();
    if (prevHeadingKey && headingKey === prevHeadingKey) {
      pushIssue({
        severity: "warning",
        category: "duplicate_heading",
        sectionId: sec.id,
        sectionCode: sec.code,
        message: `Duplicate consecutive heading "${sec.heading}".`,
        autoRepairable: false,
      });
    }
    prevHeadingKey = headingKey;

    const secBodyWithoutHeading = sec.bodyHtml.replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/i, "");
    const secPlain = stripHtmlPlain(secBodyWithoutHeading);
    if (sec.isParentOverview) {
      if (sec.worked_examples.length > 0 || sec.tablesHtml.length > 0 || secPlain.split(/\s+/).length > 150) {
        pushIssue({
          severity: "warning",
          category: "duplicate_overview",
          sectionId: sec.id,
          sectionCode: sec.code,
          message: `Parent overview "${sec.heading}" contains tables, worked examples, or >150 words despite having child sub-sections.`,
          autoRepairable: true,
        });
      }
      continue;
    }

    // Track Worked Example sequence per Sub-Strand X.Y (e.g., 1.1.1 -> 1.1.3 increments smoothly across sub-strand)
    const subStrandMatch = String(sec.code || sec.heading || "").match(/\b(\d+\.\d+)(?:\.\d+)*\b/);
    const subStrandKey = subStrandMatch ? subStrandMatch[1] : sec.id;
    if (subStrandKey !== activeWeSubStrand) {
      activeWeSubStrand = subStrandKey;
      expectedWeCounter = 0;
    }
    const secWeNums = Array.from(secPlain.matchAll(/\bWorked\s+Example\s+(\d+)\b/gi)).map((m) =>
      parseInt(m[1], 10)
    );
    if (secWeNums.length > 0) {
      let outOfOrder = false;
      for (let idx = 0; idx < secWeNums.length; idx++) {
        expectedWeCounter++;
        if (secWeNums[idx] !== expectedWeCounter) {
          outOfOrder = true;
        }
      }
      if (outOfOrder) {
        pushIssue({
          severity: "warning",
          category: "worked_example_sequence",
          sectionId: sec.id,
          sectionCode: sec.code,
          message: `Worked Example numbering in "${sec.heading}" is non-sequential (${secWeNums.slice(0, 6).join(", ")}).`,
          autoRepairable: true,
        });
      }
    }

    // Diagram title/step hygiene check (catch 1.0.0 mismatch or clipped step text)
    for (const diag of sec.diagrams || []) {
      const diagTitle = String(diag.title || "");
      const secIsIntro = /^\d+\.0\.0\b/i.test(sec.code) || /introduction/i.test(sec.heading);
      if (!secIsIntro && /\b1\.0\.0\s+Introduction/i.test(diagTitle)) {
        pushIssue({
          severity: "warning",
          category: "diagram_mismatch",
          sectionId: sec.id,
          sectionCode: sec.code,
          message: `Diagram in "${sec.heading}" still carries a generic "1.0.0 Introduction" title.`,
          autoRepairable: false,
        });
      }
    }

    // Sentence truncation check (skip false positives on units, tables, formulas, lists, or closing figures)
    const endsCleanBlock = /<\/(?:table|ul|ol|figure|blockquote|div|details|aside|section)>\s*$/i.test(secBodyWithoutHeading.trim());
    const trimmed = secPlain.replace(/\s+/g, " ").trim();
    if (trimmed.length > 40 && !endsCleanBlock) {
      const lastChar = trimmed.slice(-1);
      const endsWithScientificUnit = /(?:mol|dm|cm|mm|kg|m\/s|kPa|kJ|°C|Ω|Hz|Pa|eV|Pa|min|sec|hr|[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+|%)\s*$/i.test(trimmed);
      const endsWithDanglingStopword = /\b(?:the|of|to|in|for|and|with|that|alone|where|from|when|such as|including|or|but|because|by|is|are|was|were)$/i.test(trimmed);
      if ((!endsWithScientificUnit && !/[.!?:)"'\]\d%°→≈≤≥]/.test(lastChar)) || endsWithDanglingStopword) {
        pushIssue({
          severity: "error",
          category: "truncation",
          sectionId: sec.id,
          sectionCode: sec.code,
          message: `Section "${sec.heading}" appears to end mid-sentence ("...${trimmed.slice(-48)}").`,
          autoRepairable: true,
        });
      }
    }

    // Basic Arithmetic Verifier on simple "A * B = C" or "A / B = C" equalities inside Worked Examples
    for (const we of sec.worked_examples) {
      const weText = stripHtmlPlain(we.solutionHtml);
      const eqMatches = Array.from(
        weText.matchAll(/\b(\d+(?:\.\d+)?)\s*([×*÷/+−-])\s*(\d+(?:\.\d+)?)\s*=\s*(\d+(?:\.\d+)?)\b/g)
      );
      for (const em of eqMatches) {
        const a = Number(em[1]);
        const op = em[2];
        const b = Number(em[3]);
        const claimed = Number(em[4]);
        if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(claimed)) continue;
        let actual: number | null = null;
        if (op === "×" || op === "*") actual = a * b;
        else if ((op === "÷" || op === "/") && b !== 0) actual = a / b;
        else if (op === "+") actual = a + b;
        else if (op === "-" || op === "−") actual = a - b;
        if (actual !== null && claimed > 0) {
          const relDiff = Math.abs(actual - claimed) / Math.max(1e-9, Math.abs(actual));
          if (relDiff > 0.12 && Math.abs(actual - claimed) > 0.05) {
            pushIssue({
              severity: "warning",
              category: "arithmetic_mismatch",
              sectionId: sec.id,
              sectionCode: sec.code,
              message: `Check calculation in "${sec.heading}" (${em[0]}; exact ≈ ${Number(actual.toFixed(4))}).`,
              autoRepairable: false,
            });
          }
        }
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;

  return {
    checkedAt: Date.now(),
    passed: errorCount === 0,
    errorCount,
    warningCount,
    issues,
  };
}

/**
 * Repairs all deterministic preflight lint issues at $0.00 LLM cost, and optionally
 * runs targeted single-section continuation ONLY for sections flagged with truncation.
 */
export async function repairPreflightIssues(params: {
  masterDoc: MasterDocJson;
  unit: NotesGenerationUnitResult;
  apiKey?: string;
  userId?: string;
  modelMode?: "balanced" | "quality" | "cost";
}): Promise<{ masterDoc: MasterDocJson; lintReport: PreflightLintReport; html: string }> {
  let updated = snapshotMasterDocVersion(params.masterDoc, "Before Preflight Repair");
  const expectedMajor = inferDominantStrandNumber(
    params.unit.strandCode || updated.metadata.strandNumber,
    params.unit.canonicalStrandTitle || updated.metadata.strandTitle,
    renderMasterDocToHtml(updated)
  );
  if (expectedMajor && expectedMajor !== updated.metadata.strandNumber) {
    updated.metadata = {
      ...updated.metadata,
      strandNumber: expectedMajor,
      strandTitle:
        expectedMajor !== "1"
          ? updated.metadata.strandTitle.replace(/^\s*1\.0\b/, `${expectedMajor}.0`)
          : updated.metadata.strandTitle,
    };
  }

  const cleanHtmlDeterministic = (raw: string): string => {
    let out = String(raw || "")
      .replace(/\[\[\s*(?:FIGURE|FIG|DIAGRAM|CHART|IMG)[A-Z0-9_.\-: ]*\s*\]\]/gi, "")
      .replace(/\[VISUAL_(?:TEMPLATE|IMG):\s*([^\]|]+)[^\]]*\]/gi, '<div class="diagram-fallback-box"><p><strong>[Diagram Placeholder]</strong> $1</p></div>')
      .replace(/&amp;(amp|lt|gt|quot|apos);/gi, "&$1;")
      .replace(/THEME\s*:\s*[^\n<]*/gi, "")
      .replace(/\|\s*Page\s+\d+\s*/gi, " ")
      .replace(/Download\s+this\s+and\s+other\s+FREE[^\n<]*/gi, "")
      .replace(/<p\b[^>]*>\s*(?:Next\s*:\s*Sub-?strand|Continue to the next sub-?strand)[\s\S]*?<\/p>/gi, "");
    if (expectedMajor && expectedMajor !== "1") {
      out = out
        .replace(/(<h2\b[^>]*>\s*)1\.0\.0(\s+)/gi, `$1${expectedMajor}.0.0$2`)
        .replace(/\b1\.0\.0(\s+Introduction)/gi, `${expectedMajor}.0.0$1`);
    }
    return runAutomatedQaGate(out).cleanedHtml;
  };

  let activeRepairSubStrand = "";
  let repairWeCounter = 0;

  updated = {
    ...updated,
    sections: updated.sections.map((sec) => {
      let body = cleanHtmlDeterministic(sec.bodyHtml);
      if (sec.isParentOverview) {
        const h2Match = body.match(/<h2\b[^>]*>[\s\S]*?<\/h2>/i);
        const pMatches = Array.from(body.matchAll(/<p\b[^>]*>[\s\S]*?<\/p>/gi))
          .map((m) => m[0])
          .filter((p) => !/Worked\s+Example/i.test(p))
          .slice(0, 1);
        const figMatches = Array.from(body.matchAll(/<figure\b[\s\S]*?<\/figure>/gi)).map((m) => m[0]).slice(0, 1);
        body = [h2Match?.[0] || `<h2>${escapeHtml(sec.heading)}</h2>`, ...pMatches, ...figMatches]
          .filter(Boolean)
          .join("\n\n");
      } else {
        const subStrandMatch = String(sec.code || sec.heading || "").match(/\b(\d+\.\d+)(?:\.\d+)*\b/);
        const subStrandKey = subStrandMatch ? subStrandMatch[1] : sec.id;
        if (subStrandKey !== activeRepairSubStrand) {
          activeRepairSubStrand = subStrandKey;
          repairWeCounter = 0;
        }
        body = body.replace(
          /((?:<strong\b[^>]*>)?\s*)Worked\s+Example\s*\d+(\s*(?:\[(?:Easy|Moderate|Challenging)\])?\s*:?\s*(?:<\/strong>)?)/gi,
          (_m, pre, post) => {
            repairWeCounter++;
            return `${pre}Worked Example ${repairWeCounter}${post}`;
          }
        );
      }
      return {
        ...sec,
        bodyHtml: body,
        tablesHtml: extractTagContent(body, /<table\b[\s\S]*?<\/table>/gi),
        worked_examples: extractWorkedExamplesFromHtml(body),
        diagrams: extractTagContent(body, /<figure\b[\s\S]*?<\/figure>/gi).map((f) =>
          parseFigureMetadataFromHtml(f, params.unit.mediaPlacements)
        ),
        exercises: extractExercisesFromHtml(body),
      };
    }),
  };

  // Check if any section has truncation that needs targeted LLM completion
  const midLint = runLocalPreflightLinter({ unit: params.unit, masterDoc: updated });
  const truncatedIssues = midLint.issues.filter((i) => i.category === "truncation" && i.sectionId);
  const apiKey = params.apiKey || "";

  if (truncatedIssues.length > 0 && resolveGeminiKeyConfig(apiKey || undefined).hasAnyKey) {
    const { model } = selectTwoTierGeminiModel({
      role: "fast_utility",
      modelMode: params.modelMode || "balanced",
    });

    for (const issue of truncatedIssues.slice(0, 4)) {
      const sIdx = updated.sections.findIndex((s) => s.id === issue.sectionId);
      if (sIdx === -1) continue;
      const targetSec = updated.sections[sIdx];
      let res: any = null;
      let repairKeyTier: GeminiKeyTier = "PAID";
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const wf = await generateContentWithWaterfall({
            model,
            contents: [
              `Complete the unfinished ending of this single Kenyan CBC study notes section cleanly and accurately.`,
              `Return ONLY valid HTML inside {"completed_tail_html": "..."} that seamlessly continues from the last sentence and finishes any incomplete paragraph or closing tag cleanly. Do NOT repeat earlier text.`,
              `SECTION: ${targetSec.heading}`,
              `TAIL HTML:`,
              targetSec.bodyHtml.slice(-1800),
            ].join("\n"),
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: { completed_tail_html: { type: Type.STRING } },
                required: ["completed_tail_html"],
              },
              maxOutputTokens: 2048,
            },
            customPaidApiKey: apiKey || undefined,
          });
          res = wf.response;
          repairKeyTier = wf.keyTier;
          break;
        } catch (e: any) {
          if (attempt === 0 && /429|503|unavailable|timeout/i.test(String(e?.message || ""))) {
            await new Promise((r) => setTimeout(r, 2000));
            continue;
          }
          console.warn("[masterDocEngine] Section truncation repair failed:", e);
        }
      }
      if (!res?.text) continue;
      try {
        if (params.userId) {
          recordServerAiUsage({
            userId: params.userId,
            model,
            taskType: "edit",
            source: "notes_worker",
            promptTokens: res.usageMetadata?.promptTokenCount || 0,
            candidatesTokens: res.usageMetadata?.candidatesTokenCount || 0,
            hasCustomKey: Boolean(apiKey),
            apiKeyTier: repairKeyTier,
          });
        }
        const parsed = safeParseJsonLoose(res.text);
        if (parsed?.completed_tail_html) {
          const mergedBody = mergeTailOverlap(targetSec.bodyHtml, String(parsed.completed_tail_html));
          updated.sections[sIdx] = {
            ...targetSec,
            bodyHtml: mergedBody,
            tablesHtml: extractTagContent(mergedBody, /<table\b[\s\S]*?<\/table>/gi),
            worked_examples: extractWorkedExamplesFromHtml(mergedBody),
            exercises: extractExercisesFromHtml(mergedBody),
          };
        }
      } catch (e) {
        console.warn("[masterDocEngine] Section truncation JSON parse failed:", e);
      }
    }
  }

  const finalHtml = renderMasterDocToHtml(updated, {
    includeAnswers: true,
    preserveExistingFooterHtml: params.unit.contentHtml,
  });
  const finalLint = runLocalPreflightLinter({
    unit: { ...params.unit, contentHtml: finalHtml },
    masterDoc: updated,
  });

  return { masterDoc: updated, lintReport: finalLint, html: finalHtml };
}

export type InPlaceSectionAction =
  | "rewrite_simplify"
  | "add_kenyan_example"
  | "fix_expand"
  | "regenerate_qa"
  | "change_difficulty_mix"
  | "add_diagram"
  | "edit_diagram"
  | "reuse_diagram";

/**
 * Edits a SINGLE section of master_doc.json in place without ever regenerating the rest of the strand!
 * Sends ONLY the target section JSON + a compact 1-paragraph metadata summary to Gemini.
 */
export async function editMasterDocSectionInPlace(params: {
  masterDoc: MasterDocJson;
  unit: NotesGenerationUnitResult;
  sessionId: string;
  sectionId: string;
  action: InPlaceSectionAction;
  customInstruction?: string;
  difficultyMix?: string;
  diagramPayload?: {
    diagramId?: string;
    libraryEntryId?: string;
    title?: string;
    diagramType?: HybridDiagramType;
    imagePrompt?: string;
    steps?: string[];
    keyPoint?: string;
  };
  apiKey?: string;
  designTheme?: string;
  modelMode?: "balanced" | "quality" | "cost";
}): Promise<{
  masterDoc: MasterDocJson;
  contentHtml: string;
  mediaPlacements: NotesMediaPlacement[];
  lintReport: PreflightLintReport;
  promptTokens: number;
  candidatesTokens: number;
  modelUsed: string;
  apiKeyTier?: GeminiKeyTier;
}> {
  let working = snapshotMasterDocVersion(params.masterDoc, `Edit ${params.action}`);
  const secIdx = working.sections.findIndex((s) => s.id === params.sectionId);
  if (secIdx === -1) {
    throw new Error("Target section not found in master_doc.json.");
  }
  const targetSec = working.sections[secIdx];
  let currentPlacements: NotesMediaPlacement[] = [...(params.unit.mediaPlacements || [])];
  let promptTokens = 0;
  let candidatesTokens = 0;
  let modelUsed = "deterministic";
  let apiKeyTierUsed: GeminiKeyTier | undefined;

  // Handle Diagram Actions cleanly
  if (params.action === "reuse_diagram" && params.diagramPayload?.libraryEntryId) {
    const libEntries = readDiagramLibrary();
    const entry = libEntries.find((e) => e.id === params.diagramPayload?.libraryEntryId);
    if (!entry) throw new Error("Selected diagram library entry not found.");
    const updatedEntry = incrementDiagramLibraryUsage(entry.id) || entry;
    const anchorId = `DIAGRAM_${targetSec.code.replace(/[^a-zA-Z0-9.]/g, "_")}_LIB`;
    const placement = libraryEntryToPlacement(updatedEntry, anchorId, currentPlacements.length === 0);
    const figHtml = buildFigureBlockHtml(placement);
    working.sections[secIdx] = {
      ...targetSec,
      bodyHtml: insertFigureBeforeExercises(targetSec.bodyHtml, figHtml),
      diagrams: [
        ...targetSec.diagrams,
        {
          id: placement.mediaId,
          anchorId,
          diagramType: entry.diagramType,
          title: entry.title,
          caption: entry.caption,
          altText: entry.altText,
          steps: entry.steps || [],
          keyPoint: entry.keyPoint || "",
          pngUrl: entry.pngUrl,
          svgUrl: entry.svgUrl,
          sourceType: entry.sourceType,
          reusedFromLibrary: true,
        },
      ],
    };
    currentPlacements = [...currentPlacements, placement];
  } else if (params.action === "add_diagram" || params.action === "edit_diagram") {
    const dp = params.diagramPayload || {};
    const generated = await generateSingleCustomDiagram({
      sessionId: params.sessionId,
      grade: working.metadata.level,
      subject: working.metadata.subject,
      sectionHeading: targetSec.heading,
      title: dp.title || targetSec.heading,
      diagramType: dp.diagramType || "flowchart",
      imagePrompt: dp.imagePrompt || `Textbook diagram illustrating ${targetSec.heading}`,
      steps: dp.steps,
      keyPoint: dp.keyPoint,
      designTheme: params.designTheme,
      apiKey: params.apiKey,
    });
    const figHtml = buildFigureBlockHtml(generated.placement);
    let nextBody = targetSec.bodyHtml;
    if (params.action === "edit_diagram" && dp.diagramId) {
      const figRe = new RegExp(
        `<figure\\b[^>]*data-media-id=["']${dp.diagramId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>[\\s\\S]*?<\\/figure>`,
        "i"
      );
      if (figRe.test(nextBody)) {
        nextBody = nextBody.replace(figRe, figHtml);
      } else {
        nextBody = insertFigureBeforeExercises(nextBody, figHtml);
      }
      currentPlacements = currentPlacements.map((p) => (p.mediaId === dp.diagramId ? generated.placement : p));
    } else {
      nextBody = insertFigureBeforeExercises(nextBody, figHtml);
      currentPlacements = [...currentPlacements, generated.placement];
    }
    working.sections[secIdx] = {
      ...targetSec,
      bodyHtml: nextBody,
      diagrams: [
        ...targetSec.diagrams.filter((d) => d.id !== dp.diagramId),
        {
          id: generated.placement.mediaId,
          anchorId: generated.placement.anchorId || "",
          diagramType: generated.placement.diagramType || "flowchart",
          title: generated.placement.title || dp.title || targetSec.heading,
          caption: generated.placement.caption,
          altText: generated.placement.altText,
          steps: generated.placement.steps || [],
          keyPoint: generated.placement.keyPoint || "",
          imagePrompt: generated.placement.imagePrompt,
          pngUrl: generated.placement.pngUrl,
          svgUrl: generated.placement.svgUrl,
          sourceType: generated.placement.sourceType,
        },
      ],
    };
  } else {
    // Text/Example/Exercise in-place LLM edit using ONLY target section + compact summary
    const customPaid = params.apiKey && params.apiKey !== process.env.GEMINI_API_KEY ? params.apiKey : undefined;
    if (!resolveGeminiKeyConfig(customPaid).hasAnyKey) {
      throw new Error("Gemini API key is required for AI section editing.");
    }
    const role =
      params.action === "regenerate_qa" || params.action === "change_difficulty_mix"
        ? "fast_utility"
        : "reasoning_prose";
    const selection = selectTwoTierGeminiModel({
      role,
      modelMode: params.modelMode || "balanced",
    });
    modelUsed = selection.model;

    const compactContext = `Document: ${working.metadata.level} ${working.metadata.subject} — ${working.metadata.strandTitle} (${working.metadata.unitTitle}). Target section: ${targetSec.heading}.`;
    const actionInstructions: Record<string, string> = {
      rewrite_simplify:
        "Rewrite and simplify the prose clarity for Kenyan learners while retaining EVERY formula, table, and diagram intact. Keep any existing <figure> blocks unchanged.",
      add_kenyan_example:
        "Append 1–2 rich, relatable Kenyan everyday examples and 1 fresh Worked Example inside this section while keeping ALL existing content and <figure> blocks intact.",
      fix_expand:
        "Fix any technical gaps or incomplete thoughts and expand explanations, formulas, and common exam pitfalls with full textbook depth. Keep existing <figure> blocks intact.",
      regenerate_qa:
        "Regenerate the Self-Check / Practice Exercises and Answer Key at the bottom of this section (5 varied CBC questions with clear answers/marking points). Keep the main teaching notes and <figure> blocks intact.",
      change_difficulty_mix: `Update the Practice Exercises & Worked Examples difficulty mix in this section to match: ${
        params.difficultyMix || "2 Easy, 2 Moderate, 2 Challenging"
      }. Include full solutions/answers.`,
    };

    const { response: res, keyTier: editKeyTier } = await generateContentWithWaterfall({
      model: selection.model,
      contents: [
        `IN-PLACE SINGLE SECTION EDITOR (NEVER modify other sections).`,
        `COMPACT_CONTEXT: ${compactContext}`,
        `ACTION_REQUIRED: ${actionInstructions[params.action] || "Improve this section cleanly."}`,
        params.customInstruction ? `USER_NOTE: ${params.customInstruction}` : "",
        `Output ONLY valid JSON: {"updated_section_html": "..."} keeping <h2>${targetSec.heading}</h2> at the top and all existing <figure> elements preserved.`,
        `TARGET_SECTION_HTML:`,
        targetSec.bodyHtml.slice(0, 26000),
      ]
        .filter(Boolean)
        .join("\n"),
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: { updated_section_html: { type: Type.STRING } },
          required: ["updated_section_html"],
        },
        maxOutputTokens: 16384,
      },
      customPaidApiKey: customPaid,
    });
    apiKeyTierUsed = editKeyTier;

    promptTokens = res.usageMetadata?.promptTokenCount || 0;
    candidatesTokens = res.usageMetadata?.candidatesTokenCount || 0;
    const parsed = safeParseJsonLoose(res.text || "{}");
    const newBody = String(parsed?.updated_section_html || "").trim();
    if (!newBody) {
      throw new Error("Model returned empty section update.");
    }
    working.sections[secIdx] = {
      ...targetSec,
      bodyHtml: newBody,
      tablesHtml: extractTagContent(newBody, /<table\b[\s\S]*?<\/table>/gi),
      worked_examples: extractWorkedExamplesFromHtml(newBody),
      exercises: extractExercisesFromHtml(newBody),
    };
  }

  const contentHtml = renderMasterDocToHtml(working, {
    includeAnswers: true,
    preserveExistingFooterHtml: params.unit.contentHtml,
  });
  const lintReport = runLocalPreflightLinter({
    unit: { ...params.unit, contentHtml, mediaPlacements: currentPlacements },
    masterDoc: working,
  });

  return {
    masterDoc: working,
    contentHtml,
    mediaPlacements: currentPlacements,
    lintReport,
    promptTokens,
    candidatesTokens,
    modelUsed,
    apiKeyTier: apiKeyTierUsed,
  };
}

export function listLibraryEntriesForUi(subject?: string): DiagramLibraryEntry[] {
  const all = readDiagramLibrary();
  if (!subject) return all;
  const lower = subject.toLowerCase().trim();
  const matched = all.filter((e) => e.subject.toLowerCase().includes(lower) || lower.includes(e.subject.toLowerCase()));
  return matched.length > 0 ? matched : all;
}
