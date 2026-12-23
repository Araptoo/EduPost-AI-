import crypto from "crypto";
import fs from "fs";
import path from "path";
import * as XLSX from "xlsx";
import * as he from "he";
import {
  AlignmentType,
  BorderStyle,
  convertMillimetersToTwip,
  Document,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import { GoogleGenAI, Type } from "@google/genai";
import {
  BatchQueueRecord,
  CbcLessonPlan,
  ExamPaperFormat,
  ExamType,
  GeneratedExamPack,
  MasterDocJson,
  QuestionBankItem,
  RecordOfWorkRow,
} from "../src/types";
import { resolveExportTheme, stripHash } from "../src/lib/designThemes";
import { calculateTokenCost, selectTwoTierGeminiModel } from "../src/lib/aiOptimization";
import { recordServerAiUsage } from "./aiUsageLedger";
import { GeminiKeyTier, generateContentWithWaterfall, resolveGeminiKeyConfig } from "./geminiWaterfall";

const DATA_ROOT = path.resolve(process.cwd(), "data");
const BATCHES_FILE = path.resolve(DATA_ROOT, "notes-batches.json");

function ensureBatchesFile(): string {
  if (!fs.existsSync(DATA_ROOT)) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
  }
  return BATCHES_FILE;
}

export function readBatchQueueRecords(): BatchQueueRecord[] {
  try {
    const f = ensureBatchesFile();
    if (!fs.existsSync(f)) return [];
    const parsed = JSON.parse(fs.readFileSync(f, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeBatchQueueRecords(records: BatchQueueRecord[]): void {
  const f = ensureBatchesFile();
  fs.writeFileSync(f, JSON.stringify(records.slice(0, 100), null, 2), "utf8");
}

function stripTagsPlain(html: string): string {
  return he
    .decode(String(html || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Compact deterministic MasterDoc digest used as the byte-identical static prefix
 * for Gemini Context Caching & Gemini 4 implicit prefix caching.
 */
export function buildMasterDocCompactDigest(
  masterDoc: MasterDocJson,
  selectedSectionCodes?: string[]
): string {
  const filterSet =
    selectedSectionCodes && selectedSectionCodes.length > 0 ? new Set(selectedSectionCodes) : null;
  const targetSections = masterDoc.sections.filter(
    (s) => !filterSet || filterSet.has(s.code) || filterSet.has(s.id)
  );
  const compactSections = (targetSections.length > 0 ? targetSections : masterDoc.sections).map((sec) => ({
    code: sec.code,
    heading: sec.heading,
    isParentOverview: Boolean(sec.isParentOverview),
    summaryText: stripTagsPlain(sec.bodyHtml).slice(0, 2600),
    workedExamplesCount: sec.worked_examples.length,
    existingQuestionsCount: sec.exercises.length,
  }));

  return JSON.stringify({
    metadata: masterDoc.metadata,
    sections: compactSections,
    endSummary: stripTagsPlain(masterDoc.end_matter.summaryHtml).slice(0, 1800),
  });
}

/**
 * Explicit Gemini Context Caching wrapper (max 1h TTL + immediate delete in `finally`).
 * Only activates explicit `ai.caches.create` when prompt corpus exceeds threshold and model supports it;
 * otherwise relies cleanly on byte-identical prefix ordering for automatic implicit caching.
 */
export async function withOptionalGeminiContextCache<T>(params: {
  genAI: GoogleGenAI;
  model: string;
  systemInstruction: string;
  staticContextText: string;
  execute: (opts: { cachedContent?: string; staticContextInPrompt: string }) => Promise<T>;
}): Promise<{ result: T; usedExplicitCache: boolean; cachedTokensEstimated: number }> {
  const { genAI, model, systemInstruction, staticContextText, execute } = params;
  const approxTokens = Math.round((systemInstruction.length + staticContextText.length) / 4);

  // Explicit Context Caching requires >= 32,768 tokens on Gemini API; smaller payloads use free implicit prefix caching
  let cacheName: string | undefined = undefined;
  if (approxTokens >= 33000 && !model.includes("flash-lite")) {
    try {
      const created = await genAI.caches.create({
        model,
        config: {
          systemInstruction,
          contents: [{ role: "user", parts: [{ text: staticContextText }] }],
          ttl: "3600s",
        },
      });
      cacheName = created?.name;
    } catch (cacheErr: any) {
      console.warn("[secondaryResources] Explicit context cache skipped (using implicit prefix caching):", cacheErr?.message || cacheErr);
    }
  }

  try {
    const result = await execute({
      cachedContent: cacheName,
      staticContextInPrompt: cacheName ? "" : staticContextText,
    });
    return {
      result,
      usedExplicitCache: Boolean(cacheName),
      cachedTokensEstimated: cacheName ? approxTokens : Math.round(approxTokens * 0.75),
    };
  } finally {
    if (cacheName) {
      await genAI.caches.delete({ name: cacheName }).catch(() => {});
    }
  }
}

export async function generateTopicalQuestionBank(params: {
  userId: string;
  apiKey: string;
  masterDoc: MasterDocJson;
  selectedSectionCodes?: string[];
  questionCount?: number;
  difficultyFocus?: string;
  modelMode?: "balanced" | "quality" | "cost";
}): Promise<{
  items: QuestionBankItem[];
  modelUsed: string;
  promptTokens: number;
  candidatesTokens: number;
  cachedTokensSaved: number;
}> {
  const {
    userId,
    apiKey,
    masterDoc,
    selectedSectionCodes,
    questionCount = 20,
    difficultyFocus = "Balanced (Easy / Moderate / Challenging)",
    modelMode = "balanced",
  } = params;

  const customPaid = apiKey && apiKey !== process.env.GEMINI_API_KEY ? apiKey : undefined;
  const keyCfg = resolveGeminiKeyConfig(customPaid);
  if (!keyCfg.hasAnyKey) throw new Error("Gemini API key is required.");
  const sel = selectTwoTierGeminiModel({ role: "reasoning_exam", modelMode });
  const cacheKey = keyCfg.paidKey || keyCfg.freeKey;
  const cacheKeyTier: GeminiKeyTier = keyCfg.paidKey ? "PAID" : "FREE";
  const genAI = new GoogleGenAI({
    apiKey: cacheKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });

  const digest = buildMasterDocCompactDigest(masterDoc, selectedSectionCodes);
  const sysInstr = `You are a senior KNEC / KICD CBC curriculum examiner creating a structured Topical Question Bank & Marking Scheme for ${masterDoc.metadata.level} ${masterDoc.metadata.subject}. Output ONLY strict JSON.`;

  let keyTierUsed: GeminiKeyTier = cacheKeyTier;
  const { result: res, cachedTokensEstimated } = await withOptionalGeminiContextCache({
    genAI,
    model: sel.model,
    systemInstruction: sysInstr,
    staticContextText: `CURRICULUM_MASTER_JSON:\n${digest}`,
    execute: async ({ cachedContent, staticContextInPrompt }) => {
      const prompt = [
        staticContextInPrompt,
        `Generate ${Math.max(5, Math.min(50, questionCount))} original CBC/KNEC competency-based questions across the sections above.`,
        `DIFFICULTY_MIX: ${difficultyFocus}.`,
        `For EVERY question return: strand, sub_strand (e.g. "2.1.1 ..."), difficulty ("Easy"|"Moderate"|"Challenging"), marks (integer 1-10), cognitive_level ("Remember"|"Understand"|"Apply"|"Analyze"|"Evaluate"), question_text, marking_points (concise point-by-point marking rubric matching the marks), and brief answer_explanation.`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const config = {
        ...(cachedContent ? { cachedContent } : { systemInstruction: sysInstr }),
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  strand: { type: Type.STRING },
                  sub_strand: { type: Type.STRING },
                  difficulty: { type: Type.STRING },
                  marks: { type: Type.NUMBER },
                  cognitive_level: { type: Type.STRING },
                  question_text: { type: Type.STRING },
                  marking_points: { type: Type.ARRAY, items: { type: Type.STRING } },
                  answer_explanation: { type: Type.STRING },
                },
                required: ["strand", "sub_strand", "difficulty", "marks", "cognitive_level", "question_text", "marking_points"],
              },
            },
          },
          required: ["questions"],
        },
        maxOutputTokens: 24576,
      };
      if (cachedContent) {
        keyTierUsed = cacheKeyTier;
        return await genAI.models.generateContent({ model: sel.model, contents: prompt, config });
      }
      const wf = await generateContentWithWaterfall({
        model: sel.model,
        contents: prompt,
        config,
        customPaidApiKey: customPaid,
      });
      keyTierUsed = wf.keyTier;
      return wf.response;
    },
  });

  const parsed = JSON.parse((res.text || "{}").replace(/^```json\s*|\s*```$/g, ""));
  const items: QuestionBankItem[] = Array.isArray(parsed?.questions)
    ? parsed.questions.map((q: any, idx: number) => ({
        id: `qb_${Date.now()}_${idx + 1}`,
        strand: String(q.strand || masterDoc.metadata.strandTitle),
        sub_strand: String(q.sub_strand || masterDoc.metadata.subStrandCode),
        difficulty: (["Easy", "Moderate", "Challenging"].includes(q.difficulty) ? q.difficulty : "Moderate") as any,
        marks: Math.max(1, Number(q.marks || 2)),
        cognitive_level: (["Remember", "Understand", "Apply", "Analyze", "Evaluate"].includes(q.cognitive_level)
          ? q.cognitive_level
          : "Apply") as any,
        question_text: String(q.question_text || "").trim(),
        marking_points: Array.isArray(q.marking_points)
          ? q.marking_points.map((m: any) => String(m).trim()).filter(Boolean)
          : [],
        answer_explanation: q.answer_explanation ? String(q.answer_explanation).trim() : undefined,
      }))
    : [];

  const promptTokens = res.usageMetadata?.promptTokenCount || 0;
  const candidatesTokens = res.usageMetadata?.candidatesTokenCount || 0;
  recordServerAiUsage({
    userId,
    model: sel.model,
    taskType: "article_long",
    source: "notes_worker",
    promptTokens,
    candidatesTokens,
    hasCustomKey: Boolean(apiKey),
    apiKeyTier: keyTierUsed,
  });

  return {
    items,
    modelUsed: sel.model,
    promptTokens,
    candidatesTokens,
    cachedTokensSaved: cachedTokensEstimated,
  };
}

export async function generateExamPackJson(params: {
  userId: string;
  apiKey: string;
  masterDoc: MasterDocJson;
  examType: ExamType;
  totalMarks: number;
  duration: string;
  paperFormat: ExamPaperFormat;
  term?: string;
  selectedSectionCodes?: string[];
  modelMode?: "balanced" | "quality" | "cost";
}): Promise<{
  exam: GeneratedExamPack;
  promptTokens: number;
  candidatesTokens: number;
  cachedTokensSaved: number;
}> {
  const {
    userId,
    apiKey,
    masterDoc,
    examType,
    totalMarks,
    duration,
    paperFormat,
    term = masterDoc.metadata.term || "Term 1",
    selectedSectionCodes,
    modelMode = "balanced",
  } = params;

  const customPaid = apiKey && apiKey !== process.env.GEMINI_API_KEY ? apiKey : undefined;
  const keyCfg = resolveGeminiKeyConfig(customPaid);
  if (!keyCfg.hasAnyKey) throw new Error("Gemini API key is required.");
  const role = examType === "Random Quiz" ? "fast_quiz" : "reasoning_exam";
  const sel = selectTwoTierGeminiModel({ role, modelMode });
  const cacheKey = keyCfg.paidKey || keyCfg.freeKey;
  const cacheKeyTier: GeminiKeyTier = keyCfg.paidKey ? "PAID" : "FREE";
  const genAI = new GoogleGenAI({
    apiKey: cacheKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });

  const digest = buildMasterDocCompactDigest(masterDoc, selectedSectionCodes);
  const sysInstr = `You are a Kenyan KNEC/KICD assessment setter producing a complete Examination Paper AND Marking Scheme inside a single structured JSON response. Zero watermark/AI branding. Sum of all question marks MUST equal ${totalMarks}.`;

  let keyTierUsed: GeminiKeyTier = cacheKeyTier;
  const { result: res, cachedTokensEstimated } = await withOptionalGeminiContextCache({
    genAI,
    model: sel.model,
    systemInstruction: sysInstr,
    staticContextText: `CURRICULUM_MASTER_JSON:\n${digest}`,
    execute: async ({ cachedContent, staticContextInPrompt }) => {
      const prompt = [
        staticContextInPrompt,
        `Create a "${examType}" exam pack for ${masterDoc.metadata.level} ${masterDoc.metadata.subject} (${term}).`,
        `TOTAL_MARKS: ${totalMarks} | DURATION: ${duration} | PAPER_FORMAT: ${paperFormat}.`,
        `Return structured JSON containing exam title, candidate instructions, and sections with questions (each having strand, sub_strand, difficulty, marks, cognitive_level, question_text, and exact point-by-point marking_points summing cleanly to ${totalMarks} marks total).`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const config = {
        ...(cachedContent ? { cachedContent } : { systemInstruction: sysInstr }),
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            instructions: { type: Type.ARRAY, items: { type: Type.STRING } },
            sections: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sectionTitle: { type: Type.STRING },
                  instructions: { type: Type.STRING },
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        strand: { type: Type.STRING },
                        sub_strand: { type: Type.STRING },
                        difficulty: { type: Type.STRING },
                        marks: { type: Type.NUMBER },
                        cognitive_level: { type: Type.STRING },
                        question_text: { type: Type.STRING },
                        marking_points: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                      required: ["sub_strand", "marks", "question_text", "marking_points"],
                    },
                  },
                },
                required: ["sectionTitle", "questions"],
              },
            },
          },
          required: ["title", "instructions", "sections"],
        },
        maxOutputTokens: 28672,
      };
      if (cachedContent) {
        keyTierUsed = cacheKeyTier;
        return await genAI.models.generateContent({ model: sel.model, contents: prompt, config });
      }
      const wf = await generateContentWithWaterfall({
        model: sel.model,
        contents: prompt,
        config,
        customPaidApiKey: customPaid,
      });
      keyTierUsed = wf.keyTier;
      return wf.response;
    },
  });

  const parsed = JSON.parse((res.text || "{}").replace(/^```json\s*|\s*```$/g, ""));
  let qNum = 0;
  const sections = (Array.isArray(parsed?.sections) ? parsed.sections : []).map((sec: any) => ({
    sectionTitle: String(sec.sectionTitle || "Section A"),
    instructions: String(sec.instructions || "Answer all questions in this section."),
    questions: (Array.isArray(sec.questions) ? sec.questions : []).map((q: any) => {
      qNum++;
      return {
        id: `exq_${Date.now()}_${qNum}`,
        strand: String(q.strand || masterDoc.metadata.strandTitle),
        sub_strand: String(q.sub_strand || masterDoc.metadata.subStrandCode),
        difficulty: (["Easy", "Moderate", "Challenging"].includes(q.difficulty) ? q.difficulty : "Moderate") as any,
        marks: Math.max(1, Number(q.marks || 2)),
        cognitive_level: (["Remember", "Understand", "Apply", "Analyze", "Evaluate"].includes(q.cognitive_level)
          ? q.cognitive_level
          : "Apply") as any,
        question_text: String(q.question_text || "").trim(),
        marking_points: Array.isArray(q.marking_points)
          ? q.marking_points.map((m: any) => String(m).trim()).filter(Boolean)
          : [],
      };
    }),
  }));

  const exam: GeneratedExamPack = {
    id: `exam_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
    examType,
    title: String(parsed?.title || `${masterDoc.metadata.level} ${masterDoc.metadata.subject} — ${examType} (${term})`),
    level: masterDoc.metadata.level,
    subject: masterDoc.metadata.subject,
    term,
    totalMarks,
    duration,
    paperFormat,
    instructions: Array.isArray(parsed?.instructions)
      ? parsed.instructions.map((i: any) => String(i))
      : ["Answer ALL questions in the spaces provided.", "Show all working clearly."],
    sections,
    createdAt: Date.now(),
    modelUsed: sel.model,
    cachedTokensSaved: cachedTokensEstimated,
  };

  const promptTokens = res.usageMetadata?.promptTokenCount || 0;
  const candidatesTokens = res.usageMetadata?.candidatesTokenCount || 0;
  recordServerAiUsage({
    userId,
    model: sel.model,
    taskType: "article_long",
    source: "notes_worker",
    promptTokens,
    candidatesTokens,
    hasCustomKey: Boolean(apiKey),
    apiKeyTier: keyTierUsed,
  });

  return {
    exam,
    promptTokens,
    candidatesTokens,
    cachedTokensSaved: cachedTokensEstimated,
  };
}

export async function generateCbcLessonPlans(params: {
  userId: string;
  apiKey: string;
  masterDoc: MasterDocJson;
  selectedSectionCodes?: string[];
  startingWeek?: number;
  modelMode?: "balanced" | "quality" | "cost";
}): Promise<{
  lessonPlans: CbcLessonPlan[];
  modelUsed: string;
  promptTokens: number;
  candidatesTokens: number;
  cachedTokensSaved: number;
}> {
  const { userId, apiKey, masterDoc, selectedSectionCodes, startingWeek = 1, modelMode = "balanced" } = params;
  const customPaid = apiKey && apiKey !== process.env.GEMINI_API_KEY ? apiKey : undefined;
  const keyCfg = resolveGeminiKeyConfig(customPaid);
  if (!keyCfg.hasAnyKey) throw new Error("Gemini API key is required.");

  const sel = selectTwoTierGeminiModel({ role: "reasoning_lesson_plan", modelMode });
  const cacheKey = keyCfg.paidKey || keyCfg.freeKey;
  const cacheKeyTier: GeminiKeyTier = keyCfg.paidKey ? "PAID" : "FREE";
  const genAI = new GoogleGenAI({
    apiKey: cacheKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });

  const leafSections = masterDoc.sections.filter((s) => !s.isParentOverview);
  const targetList =
    selectedSectionCodes && selectedSectionCodes.length > 0
      ? leafSections.filter((s) => selectedSectionCodes.includes(s.code) || selectedSectionCodes.includes(s.id))
      : leafSections;
  const sectionsToMap = (targetList.length > 0 ? targetList : masterDoc.sections).slice(0, 18);

  const digest = buildMasterDocCompactDigest(masterDoc, sectionsToMap.map((s) => s.code));
  const sysInstr = `You are a Kenyan KICD curriculum specialist creating official KICD-aligned CBC/CBE Lesson Plans (1 complete plan per sub-strand listed). Output strict JSON only.`;

  let keyTierUsed: GeminiKeyTier = cacheKeyTier;
  const { result: res, cachedTokensEstimated } = await withOptionalGeminiContextCache({
    genAI,
    model: sel.model,
    systemInstruction: sysInstr,
    staticContextText: `CURRICULUM_MASTER_JSON:\n${digest}`,
    execute: async ({ cachedContent, staticContextInPrompt }) => {
      const prompt = [
        staticContextInPrompt,
        `Generate 1 official KICD CBC Lesson Plan for EACH of these ${sectionsToMap.length} sub-strands starting from Week ${startingWeek}:`,
        sectionsToMap.map((s, idx) => `${idx + 1}. ${s.heading}`).join("\n"),
        `Include: week, lesson, strand, sub_strand, specific_learning_outcomes (KSA array), key_inquiry_question, core_competencies, values, pcis (Pertinent and Contemporary Issues), learning_resources, 5-step lesson_development (introduction, exploration, guided_practice, independent_application, conclusion_reflection), and assessment.`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const config = {
        ...(cachedContent ? { cachedContent } : { systemInstruction: sysInstr }),
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            lesson_plans: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  week: { type: Type.NUMBER },
                  lesson: { type: Type.NUMBER },
                  strand: { type: Type.STRING },
                  sub_strand: { type: Type.STRING },
                  specific_learning_outcomes: { type: Type.ARRAY, items: { type: Type.STRING } },
                  key_inquiry_question: { type: Type.STRING },
                  core_competencies: { type: Type.ARRAY, items: { type: Type.STRING } },
                  values: { type: Type.ARRAY, items: { type: Type.STRING } },
                  pcis: { type: Type.ARRAY, items: { type: Type.STRING } },
                  learning_resources: { type: Type.ARRAY, items: { type: Type.STRING } },
                  lesson_development: {
                    type: Type.OBJECT,
                    properties: {
                      introduction: { type: Type.STRING },
                      exploration: { type: Type.STRING },
                      guided_practice: { type: Type.STRING },
                      independent_application: { type: Type.STRING },
                      conclusion_reflection: { type: Type.STRING },
                    },
                    required: ["introduction", "exploration", "guided_practice", "independent_application", "conclusion_reflection"],
                  },
                  assessment: { type: Type.STRING },
                  reflection_notes: { type: Type.STRING },
                },
                required: [
                  "week",
                  "lesson",
                  "strand",
                  "sub_strand",
                  "specific_learning_outcomes",
                  "key_inquiry_question",
                  "core_competencies",
                  "values",
                  "pcis",
                  "learning_resources",
                  "lesson_development",
                  "assessment",
                ],
              },
            },
          },
          required: ["lesson_plans"],
        },
        maxOutputTokens: 28672,
      };
      if (cachedContent) {
        keyTierUsed = cacheKeyTier;
        return await genAI.models.generateContent({ model: sel.model, contents: prompt, config });
      }
      const wf = await generateContentWithWaterfall({
        model: sel.model,
        contents: prompt,
        config,
        customPaidApiKey: customPaid,
      });
      keyTierUsed = wf.keyTier;
      return wf.response;
    },
  });

  const parsed = JSON.parse((res.text || "{}").replace(/^```json\s*|\s*```$/g, ""));
  const lessonPlans: CbcLessonPlan[] = (Array.isArray(parsed?.lesson_plans) ? parsed.lesson_plans : []).map(
    (lp: any, idx: number) => ({
      id: `lp_${Date.now()}_${idx + 1}`,
      week: Number(lp.week || startingWeek + Math.floor(idx / 3)),
      lesson: Number(lp.lesson || (idx % 3) + 1),
      strand: String(lp.strand || masterDoc.metadata.strandTitle),
      sub_strand: String(lp.sub_strand || sectionsToMap[idx]?.heading || masterDoc.metadata.subStrandCode),
      specific_learning_outcomes: Array.isArray(lp.specific_learning_outcomes) ? lp.specific_learning_outcomes.map(String) : [],
      key_inquiry_question: String(lp.key_inquiry_question || ""),
      core_competencies: Array.isArray(lp.core_competencies) ? lp.core_competencies.map(String) : [],
      values: Array.isArray(lp.values) ? lp.values.map(String) : [],
      pcis: Array.isArray(lp.pcis) ? lp.pcis.map(String) : [],
      learning_resources: Array.isArray(lp.learning_resources) ? lp.learning_resources.map(String) : [],
      lesson_development: lp.lesson_development || {
        introduction: "",
        exploration: "",
        guided_practice: "",
        independent_application: "",
        conclusion_reflection: "",
      },
      assessment: String(lp.assessment || ""),
      reflection_notes: lp.reflection_notes ? String(lp.reflection_notes) : undefined,
    })
  );

  const promptTokens = res.usageMetadata?.promptTokenCount || 0;
  const candidatesTokens = res.usageMetadata?.candidatesTokenCount || 0;
  recordServerAiUsage({
    userId,
    model: sel.model,
    taskType: "article_long",
    source: "notes_worker",
    promptTokens,
    candidatesTokens,
    hasCustomKey: Boolean(apiKey),
    apiKeyTier: keyTierUsed,
  });

  return {
    lessonPlans,
    modelUsed: sel.model,
    promptTokens,
    candidatesTokens,
    cachedTokensSaved: cachedTokensEstimated,
  };
}

/**
 * Deterministic 0-LLM-Token Records of Work Covered generator from MasterDoc + optional Lesson Plans.
 */
export function buildRecordsOfWorkFromMasterDoc(params: {
  masterDoc: MasterDocJson;
  lessonPlans?: CbcLessonPlan[];
  lessonsPerWeek?: number;
  startingWeek?: number;
}): RecordOfWorkRow[] {
  const { masterDoc, lessonPlans, lessonsPerWeek = 3, startingWeek = 1 } = params;
  const leafSections = masterDoc.sections.filter((s) => !s.isParentOverview);
  const sourceSections = leafSections.length > 0 ? leafSections : masterDoc.sections;

  return sourceSections.map((sec, idx) => {
    const matchedLp = lessonPlans?.find(
      (lp) => lp.sub_strand.includes(sec.code) || lp.sub_strand.toLowerCase().includes(sec.heading.toLowerCase())
    );
    const week = matchedLp?.week || startingWeek + Math.floor(idx / Math.max(1, lessonsPerWeek));
    const lessonInWeek = matchedLp?.lesson || (idx % Math.max(1, lessonsPerWeek)) + 1;
    const summarySnippet = stripTagsPlain(sec.bodyHtml.replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/i, "")).slice(0, 180);
    const diagTitles = sec.diagrams.map((d) => d.title).filter(Boolean).slice(0, 2);
    const resourcesList = [
      ...(matchedLp?.learning_resources || []),
      ...diagTitles.map((t) => `Diagram: ${t}`),
      `${masterDoc.metadata.level} ${masterDoc.metadata.subject} Study Guide`,
    ];

    return {
      id: `row_${idx + 1}`,
      week,
      lessonRange: `Lesson ${lessonInWeek}`,
      strand: masterDoc.metadata.strandTitle,
      subStrand: sec.heading,
      workCovered: summarySnippet
        ? `${sec.heading}: ${summarySnippet}${summarySnippet.length >= 178 ? "..." : ""}`
        : sec.heading,
      teachingLearningResources: Array.from(new Set(resourcesList)).join("; "),
      reference: `${masterDoc.metadata.siteName} ${masterDoc.metadata.level} ${masterDoc.metadata.subject} (${sec.code})`,
      remarks: "Taught and covered cleanly; learners completed self-check tasks.",
    };
  });
}

/**
 * Queues a Batch API job (`ai.batches`) for 50% cost discount (or tracks in local queue).
 */
export async function queueSecondaryBatchJob(params: {
  userId: string;
  apiKey?: string;
  jobId: string;
  unitId?: string;
  resourceKind: BatchQueueRecord["resourceKind"];
  label: string;
  promptText: string;
  model?: string;
}): Promise<BatchQueueRecord> {
  const model = params.model || "gemini-3.5-flash-lite";
  const estPromptTokens = Math.round(params.promptText.length / 4);
  const estOutTokens = 6000;
  const { listCost } = calculateTokenCost({
    model,
    promptTokens: estPromptTokens,
    candidatesTokens: estOutTokens,
    billableTier: "paid_credit",
  });
  const discountedCost = Number((listCost * 0.5).toFixed(5));

  let providerBatchName: string | undefined;
  if (params.apiKey) {
    try {
      const genAI = new GoogleGenAI({
        apiKey: params.apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });
      const batchRes: any = await genAI.batches.create({
        model,
        src: [{ contents: [{ role: "user", parts: [{ text: params.promptText }] }] }] as any,
        config: { displayName: params.label.slice(0, 80) },
      });
      providerBatchName = batchRes?.name;
    } catch (batchErr: any) {
      console.warn("[secondaryResources] Gemini Batch API fallback to local queue:", batchErr?.message || batchErr);
    }
  }

  const now = Date.now();
  const record: BatchQueueRecord = {
    id: `batch_${now}_${crypto.randomBytes(3).toString("hex")}`,
    userId: params.userId,
    jobId: params.jobId,
    unitId: params.unitId,
    resourceKind: params.resourceKind,
    label: params.label,
    providerBatchName,
    status: "queued",
    model,
    discountPct: 50,
    estimatedCostUsd: discountedCost,
    createdAt: now,
    updatedAt: now,
  };

  const all = readBatchQueueRecords();
  all.unshift(record);
  writeBatchQueueRecords(all);
  return record;
}

export async function refreshBatchQueueStatus(batchId: string, apiKey?: string): Promise<BatchQueueRecord | null> {
  const all = readBatchQueueRecords();
  const idx = all.findIndex((b) => b.id === batchId);
  if (idx === -1) return null;
  const rec = all[idx];
  if (rec.providerBatchName && apiKey && (rec.status === "queued" || rec.status === "running")) {
    try {
      const genAI = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });
      const remote: any = await genAI.batches.get({ name: rec.providerBatchName });
      const state = String(remote?.state || "").toUpperCase();
      if (state.includes("SUCCEEDED")) {
        rec.status = "completed";
        rec.completedAt = Date.now();
      } else if (state.includes("FAILED")) {
        rec.status = "failed";
        rec.error = remote?.error?.message || "Batch failed.";
      } else if (state.includes("RUNNING")) {
        rec.status = "running";
      }
      rec.updatedAt = Date.now();
      all[idx] = rec;
      writeBatchQueueRecords(all);
    } catch {
      // keep stored state cleanly
    }
  }
  return rec;
}

// ---------------------------------------------------------------------------
// ZERO-TOKEN DETERMINISTIC DOCX / CSV / XLSX EXPORTERS
// ---------------------------------------------------------------------------

function makeA4DocShell(
  children: (Paragraph | Table)[],
  font: string
): Document {
  const margin = convertMillimetersToTwip(18);
  return new Document({
    styles: {
      default: {
        document: {
          run: { font, size: 22, color: "1E293B" },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: convertMillimetersToTwip(210),
              height: convertMillimetersToTwip(297),
            },
            margin: { top: margin, bottom: margin, left: margin, right: margin },
          },
        },
        children,
      },
    ],
  });
}

export async function exportStudentExamDocxBuffer(
  exam: GeneratedExamPack,
  designTheme = "savanna_spark"
): Promise<Buffer> {
  const { theme } = resolveExportTheme(designTheme, exam.level, exam.subject);
  const primaryHex = stripHash(theme.colors.primary, "0F4C5C");
  const accentHex = stripHash(theme.colors.accent, "F59E0B");
  const tintHex = stripHash(theme.colors.tint, "F0F9FA");
  const font = theme.fonts.body || "Calibri";
  const contentW = convertMillimetersToTwip(210 - 36);

  const children: (Paragraph | Table)[] = [];

  // Exam Cover Header
  children.push(
    new Table({
      width: { size: contentW, type: WidthType.DXA },
      columnWidths: [contentW],
      rows: [
        new TableRow({
          cantSplit: true,
          children: [
            new TableCell({
              shading: { fill: primaryHex, type: ShadingType.CLEAR, color: "auto" },
              margins: { top: 180, bottom: 180, left: 220, right: 220 },
              borders: { bottom: { style: BorderStyle.SINGLE, size: 24, color: accentHex } },
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { after: 60 },
                  children: [new TextRun({ text: `${exam.level.toUpperCase()} • ${exam.subject.toUpperCase()} • ${exam.term.toUpperCase()}`, font, bold: true, size: 18, color: "E2E8F0" })],
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { after: 60 },
                  children: [new TextRun({ text: exam.title, font, bold: true, size: 30, color: "FFFFFF" })],
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [new TextRun({ text: `STUDENT QUESTION PAPER   |   Total Marks: ${exam.totalMarks}   |   Time: ${exam.duration}`, font, bold: true, size: 20, color: "FEF08A" })],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
    new Paragraph({ spacing: { after: 120 } }),
    new Paragraph({
      spacing: { after: 140 },
      children: [
        new TextRun({ text: "Name: _______________________________________    Adm No: _______________    Date: ___________", font, bold: true, size: 20, color: "0F172A" }),
      ],
    })
  );

  // Instructions
  children.push(
    new Paragraph({
      spacing: { after: 60 },
      children: [new TextRun({ text: "INSTRUCTIONS TO CANDIDATES", font, bold: true, size: 21, color: primaryHex })],
    })
  );
  exam.instructions.forEach((inst, i) => {
    children.push(
      new Paragraph({
        indent: { left: 320, hanging: 180 },
        spacing: { after: 40 },
        children: [new TextRun({ text: `${i + 1}. ${inst}`, font, size: 20, color: "334155" })],
      })
    );
  });
  children.push(new Paragraph({ spacing: { after: 140 } }));

  let qCounter = 0;
  for (const sec of exam.sections) {
    children.push(
      new Paragraph({
        spacing: { before: 180, after: 80 },
        shading: { fill: tintHex, type: ShadingType.CLEAR, color: "auto" },
        border: { left: { style: BorderStyle.SINGLE, size: 18, color: primaryHex, space: 6 } },
        children: [new TextRun({ text: `${sec.sectionTitle} — ${sec.instructions}`, font, bold: true, size: 22, color: primaryHex })],
      })
    );

    for (const q of sec.questions) {
      qCounter++;
      children.push(
        new Paragraph({
          spacing: { before: 100, after: 60 },
          children: [
            new TextRun({ text: `${qCounter}. `, font, bold: true, size: 21, color: primaryHex }),
            new TextRun({ text: q.question_text, font, size: 21, color: "0F172A" }),
            new TextRun({ text: `   (${q.marks} ${q.marks === 1 ? "mark" : "marks"})`, font, bold: true, size: 20, color: "475569" }),
          ],
        })
      );

      // Dotted answer lines (NO answers!)
      const lineCount = Math.min(8, Math.max(2, q.marks));
      for (let l = 0; l < lineCount; l++) {
        children.push(
          new Paragraph({
            spacing: { after: l === lineCount - 1 ? 100 : 50 },
            children: [
              new TextRun({
                text: "........................................................................................................................................",
                font,
                size: 20,
                color: "94A3B8",
              }),
            ],
          })
        );
      }
    }
  }

  return await Packer.toBuffer(makeA4DocShell(children, font));
}

export async function exportTeacherMarkingSchemeDocxBuffer(
  exam: GeneratedExamPack,
  designTheme = "savanna_spark"
): Promise<Buffer> {
  const { theme } = resolveExportTheme(designTheme, exam.level, exam.subject);
  const primaryHex = stripHash(theme.colors.primary, "0F4C5C");
  const font = theme.fonts.body || "Calibri";
  const contentW = convertMillimetersToTwip(210 - 36);

  const children: (Paragraph | Table)[] = [
    new Table({
      width: { size: contentW, type: WidthType.DXA },
      columnWidths: [contentW],
      rows: [
        new TableRow({
          cantSplit: true,
          children: [
            new TableCell({
              shading: { fill: "991B1B", type: ShadingType.CLEAR, color: "auto" },
              margins: { top: 160, bottom: 160, left: 220, right: 220 },
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { after: 40 },
                  children: [new TextRun({ text: "CONFIDENTIAL — TEACHER'S MARKING SCHEME", font, bold: true, size: 22, color: "FEF08A" })],
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [new TextRun({ text: `${exam.title}  |  Total: ${exam.totalMarks} Marks`, font, bold: true, size: 26, color: "FFFFFF" })],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
    new Paragraph({ spacing: { after: 160 } }),
  ];

  let qCounter = 0;
  for (const sec of exam.sections) {
    children.push(
      new Paragraph({
        spacing: { before: 160, after: 80 },
        children: [new TextRun({ text: sec.sectionTitle, font, bold: true, size: 24, color: primaryHex })],
      })
    );
    for (const q of sec.questions) {
      qCounter++;
      children.push(
        new Paragraph({
          spacing: { before: 80, after: 40 },
          children: [
            new TextRun({ text: `Q${qCounter} (${q.sub_strand} • ${q.marks} mks): `, font, bold: true, size: 21, color: primaryHex }),
            new TextRun({ text: q.question_text, font, italics: true, size: 20, color: "334155" }),
          ],
        })
      );
      q.marking_points.forEach((mp) => {
        children.push(
          new Paragraph({
            indent: { left: 340 },
            spacing: { after: 35 },
            children: [
              new TextRun({ text: `✓ ${mp}`, font, bold: true, size: 20, color: "B91C1C" }),
            ],
          })
        );
      });
    }
  }

  return await Packer.toBuffer(makeA4DocShell(children, font));
}

export async function exportQuestionBankDocxBuffer(params: {
  questions: QuestionBankItem[];
  title: string;
  includeAnswers: boolean;
  designTheme?: string;
}): Promise<Buffer> {
  const { questions, title, includeAnswers, designTheme = "savanna_spark" } = params;
  const { theme } = resolveExportTheme(designTheme, "Grade 11", "Curriculum");
  const primaryHex = stripHash(theme.colors.primary, "0F4C5C");
  const font = theme.fonts.body || "Calibri";

  const children: (Paragraph | Table)[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 140 },
      children: [
        new TextRun({
          text: `${title} (${includeAnswers ? "WITH MARKING SCHEME" : "QUESTIONS ONLY"})`,
          font,
          bold: true,
          size: 28,
          color: primaryHex,
        }),
      ],
    }),
  ];

  questions.forEach((q, idx) => {
    children.push(
      new Paragraph({
        spacing: { before: 100, after: 50 },
        children: [
          new TextRun({
            text: `${idx + 1}. [${q.sub_strand} | ${q.difficulty} | ${q.cognitive_level} | ${q.marks} mks] `,
            font,
            bold: true,
            size: 20,
            color: primaryHex,
          }),
          new TextRun({ text: q.question_text, font, size: 21, color: "0F172A" }),
        ],
      })
    );
    if (includeAnswers) {
      q.marking_points.forEach((mp) => {
        children.push(
          new Paragraph({
            indent: { left: 320 },
            spacing: { after: 35 },
            children: [new TextRun({ text: `✓ ${mp}`, font, bold: true, size: 19, color: "B91C1C" })],
          })
        );
      });
    }
  });

  return await Packer.toBuffer(makeA4DocShell(children, font));
}

export async function exportLessonPlansDocxBuffer(params: {
  lessonPlans: CbcLessonPlan[];
  metadata: MasterDocJson["metadata"];
  designTheme?: string;
}): Promise<Buffer> {
  const { lessonPlans, metadata, designTheme = "savanna_spark" } = params;
  const { theme } = resolveExportTheme(designTheme, metadata.level, metadata.subject);
  const primaryHex = stripHash(theme.colors.primary, "0F4C5C");
  const tintHex = stripHash(theme.colors.tint, "F0F9FA");
  const font = theme.fonts.body || "Calibri";
  const contentW = convertMillimetersToTwip(210 - 36);

  const children: (Paragraph | Table)[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 160 },
      children: [
        new TextRun({
          text: `KICD CBC LESSON PLANS — ${metadata.level} ${metadata.subject} (${metadata.strandTitle})`,
          font,
          bold: true,
          size: 26,
          color: primaryHex,
        }),
      ],
    }),
  ];

  for (const lp of lessonPlans) {
    const rows = [
      ["WEEK & LESSON", `Week ${lp.week}, Lesson ${lp.lesson}`],
      ["STRAND / SUB-STRAND", `${lp.strand} → ${lp.sub_strand}`],
      ["SPECIFIC LEARNING OUTCOMES", lp.specific_learning_outcomes.join("; ")],
      ["KEY INQUIRY QUESTION", lp.key_inquiry_question],
      ["CORE COMPETENCIES / VALUES / PCIs", `Competencies: ${lp.core_competencies.join(", ")} | Values: ${lp.values.join(", ")} | PCIs: ${lp.pcis.join(", ")}`],
      ["LEARNING RESOURCES", lp.learning_resources.join(", ")],
      ["1. INTRODUCTION", lp.lesson_development.introduction],
      ["2. EXPLORATION", lp.lesson_development.exploration],
      ["3. GUIDED PRACTICE", lp.lesson_development.guided_practice],
      ["4. INDEPENDENT APPLICATION", lp.lesson_development.independent_application],
      ["5. CONCLUSION & REFLECTION", lp.lesson_development.conclusion_reflection],
      ["ASSESSMENT", lp.assessment],
    ];

    const col1 = Math.round(contentW * 0.3);
    const col2 = contentW - col1;
    children.push(
      new Table({
        width: { size: contentW, type: WidthType.DXA },
        columnWidths: [col1, col2],
        rows: rows.map(([k, v], rIdx) =>
          new TableRow({
            cantSplit: true,
            children: [
              new TableCell({
                width: { size: col1, type: WidthType.DXA },
                shading: { fill: rIdx === 0 ? primaryHex : tintHex, type: ShadingType.CLEAR, color: "auto" },
                margins: { top: 70, bottom: 70, left: 100, right: 100 },
                children: [new Paragraph({ children: [new TextRun({ text: k, font, bold: true, size: 18, color: rIdx === 0 ? "FFFFFF" : primaryHex })] })],
              }),
              new TableCell({
                width: { size: col2, type: WidthType.DXA },
                shading: { fill: rIdx === 0 ? primaryHex : "FFFFFF", type: ShadingType.CLEAR, color: "auto" },
                margins: { top: 70, bottom: 70, left: 100, right: 100 },
                children: [new Paragraph({ children: [new TextRun({ text: v, font, bold: rIdx === 0, size: 18, color: rIdx === 0 ? "FFFFFF" : "1E293B" })] })],
              }),
            ],
          })
        ),
      }),
      new Paragraph({ spacing: { after: 200 } })
    );
  }

  return await Packer.toBuffer(makeA4DocShell(children, font));
}

export async function exportRecordsOfWorkDocxBuffer(params: {
  rows: RecordOfWorkRow[];
  metadata: MasterDocJson["metadata"];
  designTheme?: string;
}): Promise<Buffer> {
  const { rows, metadata, designTheme = "savanna_spark" } = params;
  const { theme } = resolveExportTheme(designTheme, metadata.level, metadata.subject);
  const primaryHex = stripHash(theme.colors.primary, "0F4C5C");
  const tintHex = stripHash(theme.colors.tint, "F0F9FA");
  const font = theme.fonts.body || "Calibri";
  const contentW = convertMillimetersToTwip(210 - 36);
  const widths = [
    Math.round(contentW * 0.08),
    Math.round(contentW * 0.11),
    Math.round(contentW * 0.22),
    Math.round(contentW * 0.29),
    Math.round(contentW * 0.16),
    contentW - Math.round(contentW * 0.86),
  ];

  const headers = ["WEEK", "LESSON", "STRAND & SUB-STRAND", "WORK COVERED", "RESOURCES", "REMARKS"];
  const tableRows: TableRow[] = [
    new TableRow({
      tableHeader: true,
      children: headers.map(
        (h, i) =>
          new TableCell({
            width: { size: widths[i], type: WidthType.DXA },
            shading: { fill: primaryHex, type: ShadingType.CLEAR, color: "auto" },
            margins: { top: 80, bottom: 80, left: 80, right: 80 },
            children: [new Paragraph({ children: [new TextRun({ text: h, font, bold: true, size: 17, color: "FFFFFF" })] })],
          })
      ),
    }),
    ...rows.map((r, rIdx) => {
      const vals = [String(r.week), r.lessonRange, `${r.strand} / ${r.subStrand}`, r.workCovered, r.teachingLearningResources, r.remarks];
      return new TableRow({
        cantSplit: true,
        children: vals.map(
          (val, i) =>
            new TableCell({
              width: { size: widths[i], type: WidthType.DXA },
              shading: { fill: rIdx % 2 === 1 ? tintHex : "FFFFFF", type: ShadingType.CLEAR, color: "auto" },
              margins: { top: 70, bottom: 70, left: 80, right: 80 },
              children: [new Paragraph({ children: [new TextRun({ text: val, font, size: 16, color: "1E293B" })] })],
            })
        ),
      });
    }),
  ];

  const children: (Paragraph | Table)[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 140 },
      children: [
        new TextRun({
          text: `RECORDS OF WORK COVERED — ${metadata.level} ${metadata.subject} (${metadata.strandTitle})`,
          font,
          bold: true,
          size: 26,
          color: primaryHex,
        }),
      ],
    }),
    new Table({
      width: { size: contentW, type: WidthType.DXA },
      columnWidths: widths,
      rows: tableRows,
    }),
  ];

  return await Packer.toBuffer(makeA4DocShell(children, font));
}

export function exportRecordsOfWorkCsv(rows: RecordOfWorkRow[]): string {
  const esc = (s: string) => `"${String(s || "").replace(/"/g, '""')}"`;
  const header = ["Week", "Lesson", "Strand", "Sub-strand", "Work Covered", "Teaching & Learning Resources", "Reference", "Remarks"];
  const lines = [
    header.map(esc).join(","),
    ...rows.map((r) =>
      [r.week, r.lessonRange, r.strand, r.subStrand, r.workCovered, r.teachingLearningResources, r.reference, r.remarks]
        .map((v) => esc(String(v)))
        .join(",")
    ),
  ];
  return lines.join("\n");
}

export function exportRecordsOfWorkXlsxBuffer(
  rows: RecordOfWorkRow[],
  metadata: MasterDocJson["metadata"]
): Buffer {
  const sheetData = rows.map((r) => ({
    Week: r.week,
    Lesson: r.lessonRange,
    Strand: r.strand,
    "Sub-strand": r.subStrand,
    "Work Covered": r.workCovered,
    "Teaching & Learning Resources": r.teachingLearningResources,
    Reference: r.reference,
    Remarks: r.remarks,
  }));
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sheetData);
  XLSX.utils.book_append_sheet(wb, ws, `${metadata.subject || "Records"}`.slice(0, 30));
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
