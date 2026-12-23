import crypto from "crypto";
import fs from "fs";
import path from "path";
import os from "os";
import { Type } from "@google/genai";
import { generateContentWithWaterfall } from "./geminiWaterfall";
import { StoredNotesSession } from "./notesExtractor";

export interface KicdSubStrandBlueprint {
  code: string;
  title: string;
  suggestedLessons?: number;
  specificLearningOutcomes: string[];
  learningExperiences: string[];
  keyInquiryQuestions: string[];
  coreCompetencies: string[];
  values: string[];
  pcis: string[];
  lessonTopics?: string[];
  recommendedVisuals?: string[];
  keyTerms?: string[];
}

export interface KicdStrandBlueprint {
  strandNumber: number;
  strandTitle: string;
  totalLessons?: number;
  subStrands: KicdSubStrandBlueprint[];
  recommendedVisuals?: string[];
  keyTerms?: string[];
}

export interface KicdCurriculumBlueprint {
  id: string;
  grade: string;
  subject: string;
  sourceType: "kicd_online" | "saved_drive_or_upload" | "scanned_pdf_ocr";
  verified: boolean;
  sourceUrl?: string;
  sourceFileName?: string;
  strands: KicdStrandBlueprint[];
  createdAt: number;
  updatedAt: number;
}

const DATA_ROOT = path.resolve(process.cwd(), "data");
const BLUEPRINTS_DIR = path.resolve(DATA_ROOT, "kicd-blueprints");

function ensureDir(): void {
  if (!fs.existsSync(BLUEPRINTS_DIR)) {
    fs.mkdirSync(BLUEPRINTS_DIR, { recursive: true });
  }
}

function getBlueprintFilePath(grade: string, subject: string): string {
  ensureDir();
  const safeName = `${grade}_${subject}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "_")
    .replace(/_+/g, "_");
  return path.resolve(BLUEPRINTS_DIR, `${safeName}.json`);
}

export function loadSavedBlueprint(grade: string, subject: string): KicdCurriculumBlueprint | null {
  try {
    const file = getBlueprintFilePath(grade, subject);
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.strands)) {
      return parsed as KicdCurriculumBlueprint;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveBlueprint(blueprint: KicdCurriculumBlueprint): void {
  try {
    const file = getBlueprintFilePath(blueprint.grade, blueprint.subject);
    const tmp = `${file}.${process.pid}.tmp`;
    const record = {
      ...blueprint,
      updatedAt: Date.now(),
    };
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    console.warn("[KicdBlueprintEngine] Failed to save blueprint:", err);
  }
}

export async function fetchVerifiedKicdOnlineBlueprint(params: {
  grade: string;
  subject: string;
  apiKey?: string;
  customPaidApiKey?: string;
}): Promise<KicdCurriculumBlueprint | null> {
  const apiKey = (params.apiKey || process.env.GEMINI_API_KEY || process.env.API_KEY || "").trim();
  if (!apiKey) return null;

  try {
    const searchPrompt = [
      `Search official KICD portals (site:kicd.ac.ke or site:resources.kicd.ac.ke) for the Kenyan Competency-Based Curriculum (CBC / CBE) design for: ${params.grade} ${params.subject}.`,
      `Extract the authoritative curriculum structure as a JSON object containing an array of strands.`,
      `Each strand must include: strandNumber (number), strandTitle (string), totalLessons (number), and subStrands (array).`,
      `Each subStrand must include: code (e.g. "1.1"), title (string), suggestedLessons (number), specificLearningOutcomes (string[]), learningExperiences (string[]), keyInquiryQuestions (string[]), coreCompetencies (string[]), values (string[]), and pcis (string[]).`,
      `Ensure 100% fidelity to official KICD syllabi. Return strictly valid JSON matching the requested schema.`,
    ].join("\n");

    const { response: res } = await generateContentWithWaterfall({
      model: "gemini-3.5-flash-lite",
      contents: searchPrompt,
      config: {
        tools: [{ googleSearch: {} }],
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            strands: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  strandNumber: { type: Type.INTEGER },
                  strandTitle: { type: Type.STRING },
                  totalLessons: { type: Type.INTEGER },
                  subStrands: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        code: { type: Type.STRING },
                        title: { type: Type.STRING },
                        suggestedLessons: { type: Type.INTEGER },
                        specificLearningOutcomes: { type: Type.ARRAY, items: { type: Type.STRING } },
                        learningExperiences: { type: Type.ARRAY, items: { type: Type.STRING } },
                        keyInquiryQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
                        coreCompetencies: { type: Type.ARRAY, items: { type: Type.STRING } },
                        values: { type: Type.ARRAY, items: { type: Type.STRING } },
                        pcis: { type: Type.ARRAY, items: { type: Type.STRING } },
                        lessonTopics: { type: Type.ARRAY, items: { type: Type.STRING } },
                        recommendedVisuals: { type: Type.ARRAY, items: { type: Type.STRING } },
                        keyTerms: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                      required: ["code", "title", "specificLearningOutcomes"],
                    },
                  },
                },
                required: ["strandNumber", "strandTitle", "subStrands"],
              },
            },
          },
          required: ["strands"],
        },
        maxOutputTokens: 8192,
      },
      customPaidApiKey: params.customPaidApiKey,
    });

    const rawText = res.text || "";
    if (!rawText.trim()) return null;

    const parsed = JSON.parse(rawText);
    if (!parsed || !Array.isArray(parsed.strands) || parsed.strands.length === 0) {
      return null;
    }

    const searchChunks = res.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const kicdChunk = searchChunks.find((c: any) => {
      const uri = String(c?.web?.uri || "").toLowerCase();
      return uri.includes("kicd.ac.ke");
    });
    if (!kicdChunk || !kicdChunk.web?.uri) {
      return null;
    }
    const kicdSourceUrl = kicdChunk.web.uri;

    const blueprint: KicdCurriculumBlueprint = {
      id: `kicd_bp_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      grade: params.grade,
      subject: params.subject,
      sourceType: "kicd_online",
      verified: true,
      sourceUrl: kicdSourceUrl,
      strands: parsed.strands,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    saveBlueprint(blueprint);
    return blueprint;
  } catch (err) {
    console.warn("[KicdBlueprintEngine] Tier 1 KICD Online search failed:", err);
    return null;
  }
}

export function buildBlueprintFromStoredSession(session: StoredNotesSession): KicdCurriculumBlueprint {
  const strandMap = new Map<number, KicdStrandBlueprint>();

  for (const u of session.units) {
    const strandNumMatch = String(u.strandCode || "1").match(/^(\d+)/);
    const strandNum = strandNumMatch ? parseInt(strandNumMatch[1], 10) : 1;

    let strand = strandMap.get(strandNum);
    if (!strand) {
      strand = {
        strandNumber: strandNum,
        strandTitle: u.strandTitle || `Strand ${strandNum}.0`,
        totalLessons: 0,
        subStrands: [],
      };
      strandMap.set(strandNum, strand);
    }

    strand.subStrands.push({
      code: u.subStrandCode || `${strandNum}.1`,
      title: u.title,
      suggestedLessons: u.allocatedLessons || 3,
      specificLearningOutcomes: u.slos || [
        `Examine key concepts and principles of ${u.title}.`,
        `Apply knowledge from ${u.title} to practical Kenyan contexts.`,
      ],
      learningExperiences: u.scopeHints || [
        `Guided classroom discussion on ${u.title}.`,
        `Collaborative group inquiry and presentation.`,
      ],
      keyInquiryQuestions: u.kiqs || [
        `What are the core principles of ${u.title}?`,
        `How does ${u.title} apply in everyday life?`,
      ],
      coreCompetencies: ["Critical Thinking and Problem Solving", "Communication and Collaboration", "Learning to Learn"],
      values: ["Responsibility", "Integrity", "Unity"],
      pcis: ["Environmental Education", "Financial Literacy"],
    });
    strand.totalLessons = (strand.totalLessons || 0) + (u.allocatedLessons || 3);
  }

  const strands = Array.from(strandMap.values()).sort((a, b) => a.strandNumber - b.strandNumber);

  const blueprint: KicdCurriculumBlueprint = {
    id: `kicd_bp_session_${session.id}`,
    grade: session.level,
    subject: session.subject,
    sourceType: "saved_drive_or_upload",
    verified: false,
    sourceFileName: session.fileName,
    strands,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  saveBlueprint(blueprint);
  return blueprint;
}

export async function extractBlueprintFromScannedPdfVision(params: {
  pdfBuffer: Buffer;
  grade: string;
  subject: string;
  fileName: string;
  apiKey?: string;
  customPaidApiKey?: string;
}): Promise<KicdCurriculumBlueprint | null> {
  const apiKey = (params.apiKey || process.env.GEMINI_API_KEY || process.env.API_KEY || "").trim();
  if (!apiKey) return null;
  if (params.pdfBuffer.length > 40 * 1024 * 1024) {
    throw new Error("PDF file size exceeds 40 MB limit.");
  }

  let tempFilePath: string | null = null;
  let remoteFile: any = null;

  try {
    const { GoogleGenAI } = await import("@google/genai");
    const ai = new GoogleGenAI({ apiKey });

    const prompt = [
      `Analyze this scanned KICD Curriculum Design PDF for ${params.grade} ${params.subject}.`,
      `Extract all substantive Strands, Sub-Strands, Specific Learning Outcomes (SLOs), Suggested Learning Experiences, Key Inquiry Questions (KIQs), Core Competencies, Values, and PCIs as a structured JSON object with an array of strands.`,
      `Return strictly valid JSON matching the required schema.`,
    ].join("\n");

    let filePart: any;
    const isLarge = params.pdfBuffer.length > 15 * 1024 * 1024;

    if (isLarge) {
      tempFilePath = path.resolve(os.tmpdir() || "/tmp", `kicd_pdf_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.pdf`);
      fs.writeFileSync(tempFilePath, params.pdfBuffer);

      remoteFile = await ai.files.upload({
        file: tempFilePath,
        config: { mimeType: "application/pdf" },
      });

      let attempts = 0;
      while (remoteFile?.state === "PROCESSING" && attempts < 15) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        remoteFile = await ai.files.get({ name: remoteFile.name });
        attempts++;
      }

      if (remoteFile?.state === "FAILED") {
        throw new Error("Gemini Files API failed to process the uploaded PDF.");
      }

      filePart = remoteFile;
    } else {
      filePart = {
        inlineData: {
          mimeType: "application/pdf",
          data: params.pdfBuffer.toString("base64"),
        },
      };
    }

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: [
        filePart,
        { text: prompt },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            strands: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  strandNumber: { type: Type.INTEGER },
                  strandTitle: { type: Type.STRING },
                  totalLessons: { type: Type.INTEGER },
                  subStrands: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        code: { type: Type.STRING },
                        title: { type: Type.STRING },
                        suggestedLessons: { type: Type.INTEGER },
                        specificLearningOutcomes: { type: Type.ARRAY, items: { type: Type.STRING } },
                        learningExperiences: { type: Type.ARRAY, items: { type: Type.STRING } },
                        keyInquiryQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
                        coreCompetencies: { type: Type.ARRAY, items: { type: Type.STRING } },
                        values: { type: Type.ARRAY, items: { type: Type.STRING } },
                        pcis: { type: Type.ARRAY, items: { type: Type.STRING } },
                        lessonTopics: { type: Type.ARRAY, items: { type: Type.STRING } },
                        recommendedVisuals: { type: Type.ARRAY, items: { type: Type.STRING } },
                        keyTerms: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                      required: ["code", "title", "specificLearningOutcomes"],
                    },
                  },
                },
                required: ["strandNumber", "strandTitle", "subStrands"],
              },
            },
          },
          required: ["strands"],
        },
        maxOutputTokens: 8192,
      },
    });

    const rawText = response.text || "";
    if (!rawText.trim()) return null;

    const parsed = JSON.parse(rawText);
    if (!parsed || !Array.isArray(parsed.strands)) return null;

    const blueprint: KicdCurriculumBlueprint = {
      id: `kicd_bp_ocr_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      grade: params.grade,
      subject: params.subject,
      sourceType: "scanned_pdf_ocr",
      verified: false,
      sourceFileName: params.fileName,
      strands: parsed.strands,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    saveBlueprint(blueprint);
    return blueprint;
  } catch (err) {
    console.warn("[KicdBlueprintEngine] Tier 3 Scanned PDF Vision OCR failed:", err);
    return null;
  } finally {
    if (tempFilePath && fs.existsSync(tempFilePath)) {
      try {
        fs.unlinkSync(tempFilePath);
      } catch {}
    }
    if (remoteFile?.name) {
      try {
        const { GoogleGenAI } = await import("@google/genai");
        const ai = new GoogleGenAI({ apiKey });
        await ai.files.delete({ name: remoteFile.name });
      } catch {}
    }
  }
}

export async function resolveKicdCurriculumBlueprint(params: {
  grade: string;
  subject: string;
  session?: StoredNotesSession | null;
  pdfBuffer?: Buffer;
  fileName?: string;
  apiKey?: string;
  customPaidApiKey?: string;
}): Promise<{ blueprint: KicdCurriculumBlueprint | null; alignmentSource: string }> {
  let bp = loadSavedBlueprint(params.grade, params.subject);
  if (bp) {
    const label = bp.verified
      ? "KICD Online Verified"
      : bp.sourceType === "scanned_pdf_ocr"
      ? "Scanned PDF Vision OCR"
      : "Uploaded Curriculum PDF";
    return { blueprint: bp, alignmentSource: label };
  }

  if (params.session) {
    bp = buildBlueprintFromStoredSession(params.session);
    return { blueprint: bp, alignmentSource: "Uploaded Curriculum PDF" };
  }

  bp = await fetchVerifiedKicdOnlineBlueprint({
    grade: params.grade,
    subject: params.subject,
    apiKey: params.apiKey,
    customPaidApiKey: params.customPaidApiKey,
  });
  if (bp) {
    return { blueprint: bp, alignmentSource: "KICD Online Verified" };
  }

  if (params.pdfBuffer && params.fileName) {
    bp = await extractBlueprintFromScannedPdfVision({
      pdfBuffer: params.pdfBuffer,
      grade: params.grade,
      subject: params.subject,
      fileName: params.fileName,
      apiKey: params.apiKey,
      customPaidApiKey: params.customPaidApiKey,
    });
    if (bp) {
      return { blueprint: bp, alignmentSource: "Scanned PDF Vision OCR" };
    }
  }

  return { blueprint: null, alignmentSource: "None" };
}
