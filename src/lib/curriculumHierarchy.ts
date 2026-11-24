import {
  NotesCurriculumHierarchy,
  NotesPublishDestinationConfig,
  NotesPublishDestinationType,
  NotesResourceType,
  NotesSchoolLevel,
} from "../types";

export const RESOURCE_TYPE_OPTIONS: NotesResourceType[] = [
  "Study Notes",
  "Schemes of Work",
  "Lesson Plans",
  "Curriculum Design",
  "Exams",
  "Power Point Notes",
  "Circulars",
];

export const SCHOOL_LEVEL_OPTIONS: NotesSchoolLevel[] = [
  "Pre-Primary (PP0-PP2)",
  "Lower Primary (Grade 1-3)",
  "Upper Primary (Grade 4-6)",
  "Junior School (Grade 7-9)",
  "Senior School (Grade 10-12)",
];

export const GRADE_OPTIONS: string[] = [
  "PP0",
  "PP1",
  "PP2",
  "Grade 1",
  "Grade 2",
  "Grade 3",
  "Grade 4",
  "Grade 5",
  "Grade 6",
  "Grade 7",
  "Grade 8",
  "Grade 9",
  "Grade 10",
  "Grade 11",
  "Grade 12",
  "Form 1",
  "Form 2",
  "Form 3",
  "Form 4",
];

export const DEFAULT_NOTES_DESTINATION: NotesPublishDestinationConfig = {
  type: "docs",
  docsBaseSlug: "study-notes",
  parentPageId: null,
  parentPageSlug: "",
  createParentPagePerSeries: true,
  customPostType: "",
  customCategoryTaxonomy: "",
  customTagTaxonomy: "",
  sequentialMenuOrder: true,
};

export function normalizeGradeLabel(rawLevel: string | undefined): string {
  const clean = String(rawLevel || "").replace(/\s+/g, " ").trim();
  if (!clean) return "Grade 11";
  const ppMatch = clean.match(/\bPP\s*([0-2])\b/i);
  if (ppMatch) return `PP${ppMatch[1]}`;
  const gradeMatch = clean.match(/\bGrade\s*(\d{1,2})\b/i);
  if (gradeMatch) return `Grade ${gradeMatch[1]}`;
  const formMatch = clean.match(/\bForm\s*([1-4])\b/i);
  if (formMatch) return `Form ${formMatch[1]}`;
  if (/pre-?primary/i.test(clean)) return "PP1";
  if (/lower\s*primary/i.test(clean)) return "Grade 3";
  if (/upper\s*primary/i.test(clean)) return "Grade 6";
  if (/junior\s*(?:school|secondary)/i.test(clean)) return "Grade 8";
  if (/senior\s*(?:school|secondary)/i.test(clean)) return "Grade 11";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function inferSchoolLevelFromGrade(rawGrade: string | undefined): NotesSchoolLevel {
  const g = normalizeGradeLabel(rawGrade).toLowerCase();
  if (/pp\s*[0-2]|pre-?primary/.test(g)) return "Pre-Primary (PP0-PP2)";
  const gradeNum = Number(g.match(/\bgrade\s*(\d{1,2})\b/i)?.[1] || 0);
  if (gradeNum >= 1 && gradeNum <= 3) return "Lower Primary (Grade 1-3)";
  if (gradeNum >= 4 && gradeNum <= 6) return "Upper Primary (Grade 4-6)";
  if (gradeNum >= 7 && gradeNum <= 9) return "Junior School (Grade 7-9)";
  if (gradeNum >= 10 && gradeNum <= 12) return "Senior School (Grade 10-12)";
  if (/form\s*[1-4]|senior/.test(g)) return "Senior School (Grade 10-12)";
  if (/junior/.test(g)) return "Junior School (Grade 7-9)";
  return "Senior School (Grade 10-12)";
}

export function inferResourceTypeFromDocument(fileName: string, fileType?: string): NotesResourceType {
  const lower = String(fileName || "").toLowerCase();
  if (/scheme[s]?\s*of\s*work/.test(lower)) return "Schemes of Work";
  if (/lesson\s*plan/.test(lower)) return "Lesson Plans";
  if (/curriculum\s*design/.test(lower)) return "Curriculum Design";
  if (/\b(exam|assessment|opener|midterm|end\s*term|mock|kpsea|kjsea|kcse)\b/.test(lower)) return "Exams";
  if (/\bcircular/.test(lower)) return "Circulars";
  if (fileType === "pptx") return "Power Point Notes";
  return "Study Notes";
}

export function buildDefaultHierarchy(params: {
  level?: string;
  subject?: string;
  fileName?: string;
  fileType?: string;
  resourceType?: string;
  schoolLevel?: string;
}): NotesCurriculumHierarchy {
  const grade = normalizeGradeLabel(params.level);
  const schoolLevel =
    (params.schoolLevel || "").trim() || inferSchoolLevelFromGrade(grade);
  const resourceType =
    (params.resourceType || "").trim() ||
    inferResourceTypeFromDocument(params.fileName || "", params.fileType);
  const subject = (params.subject || "").trim() || "Curriculum Notes";

  return {
    resourceType,
    schoolLevel,
    grade,
    subject,
  };
}

/**
 * Normalizes dotted numeric sequences cleanly (e.g. "3.3.1" -> "3-3-1")
 * before replacing punctuation so we never produce awkward "-and-3-3-1-" joins.
 */
export function slugifyCurriculumText(input: string, maxLen = 78): string {
  const normalizedDots = String(input || "lesson-notes")
    .replace(/(\d)\.(\d)/g, "$1-$2")
    .replace(/(\d)\.(\d)/g, "$1-$2") // run twice for chained 3.3.1
    .replace(/(\d)\.(\d)/g, "$1-$2");

  return normalizedDots
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
}

/**
 * Produces canonical strand names like "1.0 Health and Fitness", "2.0 Coaching",
 * stripping redundant prefixes ("Strand 2.0: Coaching" -> "2.0 Coaching") to prevent taxonomy clutter.
 */
export function normalizeCanonicalStrand(
  strandCode: string,
  strandTitle: string
): {
  strandCode: string;
  strandTitle: string;
  canonicalLabel: string;
} {
  const codeRaw = String(strandCode || "1.0").trim();
  const majorMatch = codeRaw.match(/^(\d+)/);
  const major = majorMatch ? majorMatch[1] : "1";
  const normalizedCode = `${major}.0`;

  let cleanTitle = String(strandTitle || "")
    .replace(/^#+\s*/, "")
    .replace(/^\s*STRAND\s+\d+(?:\.\d+)*[:.\-\s]*/i, "")
    .replace(new RegExp(`^\\s*${major}(?:\\.0+)?\\s*[:.\\-]?\\s*`, "i"), "")
    .replace(/^\s*[:.\-]+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleanTitle || /^strand\s*\d*$/i.test(cleanTitle)) {
    cleanTitle = normalizedCode === "0.0" ? "Introduction & Overview" : `Strand ${normalizedCode}`;
  }

  return {
    strandCode: normalizedCode,
    strandTitle: cleanTitle,
    canonicalLabel:
      cleanTitle.toLowerCase() === `strand ${normalizedCode}`.toLowerCase()
        ? cleanTitle
        : `${normalizedCode} ${cleanTitle}`,
  };
}

export function normalizeSubStrandTitle(subStrandCode: string, title: string): string {
  const cleanCode = String(subStrandCode || "").trim();
  let cleanTitle = String(title || "")
    .replace(/^#+\s*/, "")
    .replace(/^\s*SUB-?STRAND\s+\d+(?:\.\d+)*[:.\-\s]*/i, "")
    .replace(/^\s*(?:and\s+)?\d+(?:\.\d+){1,3}[:.\-\s]+/i, "")
    .replace(/^\s*[:.\-]+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleanTitle) {
    cleanTitle = cleanCode ? `Sub-Strand ${cleanCode}` : "Lesson Notes";
  }
  return cleanTitle;
}

export function normalizeSubStrandTermName(
  subStrandCode: string,
  title: string,
  isFrontMatter?: boolean
): string {
  if (isFrontMatter || subStrandCode === "0.0") {
    return "0.0 Introduction & Overview";
  }
  const cleanCode = String(subStrandCode || "").trim();
  const cleanTitle = normalizeSubStrandTitle(cleanCode, title);
  if (!cleanCode || /^S\d+$/i.test(cleanCode)) {
    return cleanTitle.slice(0, 72);
  }
  return `${cleanCode} ${cleanTitle}`.slice(0, 72);
}

/**
 * Computes deterministic sequential menu_order matching curriculum numbering:
 *   0.0 -> 0
 *   1.0 -> 10000
 *   1.2 -> 10200
 *   2.0 -> 20000
 *   3.3.1 -> 30301
 */
export function computeSequentialMenuOrder(
  subStrandCode: string,
  index: number,
  isFrontMatter?: boolean
): number {
  if (isFrontMatter || String(subStrandCode || "").trim() === "0.0") {
    return 0;
  }
  const match = String(subStrandCode || "").match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (match) {
    const major = Number(match[1] || 0);
    const minor = Number(match[2] || 0);
    const patch = Number(match[3] || 0);
    return major * 10000 + minor * 100 + patch;
  }
  const slideMatch = String(subStrandCode || "").match(/^S(\d+)$/i);
  if (slideMatch) {
    return Number(slideMatch[1]) * 100;
  }
  return (index + 1) * 100;
}

export function buildCurriculumUnitSlug(params: {
  grade: string;
  subject: string;
  subStrandCode: string;
  title: string;
  isFrontMatter?: boolean;
}): string {
  const basePrefix = slugifyCurriculumText(`${params.grade} ${params.subject}`, 34);
  const codePart = slugifyCurriculumText(params.subStrandCode, 14);
  const cleanTitle = normalizeSubStrandTitle(params.subStrandCode, params.title);
  let titlePart = slugifyCurriculumText(cleanTitle, 46)
    .replace(/^(?:and|or|the)-+/i, "")
    .replace(/-+(?:and|or|the)$/i, "");

  // Avoid repeating code if titlePart already starts with codePart
  if (codePart && titlePart.startsWith(`${codePart}-`)) {
    titlePart = titlePart.slice(codePart.length + 1);
  }

  const parts = [basePrefix, codePart, titlePart].filter(Boolean);
  return parts.join("-").replace(/-+/g, "-").replace(/^-+|-+$/g, "") || "curriculum-lesson";
}

export function normalizeDestinationConfig(
  destination?: Partial<NotesPublishDestinationConfig> | null
): NotesPublishDestinationConfig {
  const rawType = destination?.type;
  const type: NotesPublishDestinationType =
    rawType === "posts" || rawType === "pages" || rawType === "custom" ? rawType : "docs";

  const docsBaseSlug = slugifyCurriculumText(destination?.docsBaseSlug || "study-notes", 40) || "study-notes";
  const parentPageSlug = destination?.parentPageSlug
    ? slugifyCurriculumText(destination.parentPageSlug, 60)
    : "";

  const rawCustomCpt = String(destination?.customPostType || "")
    .trim()
    .replace(/^\/?wp-json\/wp\/v2\//i, "")
    .replace(/^\/+|\/+$/g, "");
  const customPostType = rawCustomCpt.replace(/[^a-zA-Z0-9_-]/g, "");

  const cleanTax = (val?: string) =>
    String(val || "")
      .trim()
      .replace(/^\/?wp-json\/wp\/v2\//i, "")
      .replace(/^\/+|\/+$/g, "")
      .replace(/[^a-zA-Z0-9_-]/g, "");

  return {
    type,
    docsBaseSlug,
    parentPageId:
      destination?.parentPageId && Number(destination.parentPageId) > 0
        ? Number(destination.parentPageId)
        : null,
    parentPageSlug,
    createParentPagePerSeries: destination?.createParentPagePerSeries !== false,
    customPostType,
    customCategoryTaxonomy: cleanTax(destination?.customCategoryTaxonomy),
    customTagTaxonomy: cleanTax(destination?.customTagTaxonomy),
    sequentialMenuOrder: destination?.sequentialMenuOrder !== false,
  };
}

export function resolveWpEndpointsForDestination(
  destination?: Partial<NotesPublishDestinationConfig> | null
): {
  type: NotesPublishDestinationType;
  restBase: string;
  categoryTaxonomy: string | null;
  tagTaxonomy: string | null;
  supportsMenuOrder: boolean;
  supportsParentPage: boolean;
  docsBaseSlug: string;
} {
  const norm = normalizeDestinationConfig(destination);

  if (norm.type === "docs") {
    return {
      type: "docs",
      restBase: "docs",
      categoryTaxonomy: "doc_category",
      tagTaxonomy: "doc_tag",
      supportsMenuOrder: true,
      supportsParentPage: false,
      docsBaseSlug: norm.docsBaseSlug || "study-notes",
    };
  }

  if (norm.type === "pages") {
    return {
      type: "pages",
      restBase: "pages",
      categoryTaxonomy: null,
      tagTaxonomy: null,
      supportsMenuOrder: true,
      supportsParentPage: true,
      docsBaseSlug: norm.docsBaseSlug || "study-notes",
    };
  }

  if (norm.type === "custom") {
    return {
      type: "custom",
      restBase: norm.customPostType || "posts",
      categoryTaxonomy: norm.customCategoryTaxonomy || null,
      tagTaxonomy: norm.customTagTaxonomy || null,
      supportsMenuOrder: true,
      supportsParentPage: false,
      docsBaseSlug: norm.docsBaseSlug || "study-notes",
    };
  }

  return {
    type: "posts",
    restBase: "posts",
    categoryTaxonomy: "categories",
    tagTaxonomy: "tags",
    supportsMenuOrder: false,
    supportsParentPage: false,
    docsBaseSlug: norm.docsBaseSlug || "study-notes",
  };
}

/**
 * Predicts the clean destination permalink path/URL before live WordPress permalinks return.
 *   - docs: /study-notes/<slug>/ (or configurable docsBaseSlug)
 *   - posts: /<slug>/
 *   - pages: /<parent-slug>/<slug>/ (or /<slug>/)
 *   - custom: /<customPostType>/<slug>/
 */
export function formatDestinationUnitUrl(params: {
  destination?: Partial<NotesPublishDestinationConfig> | null;
  urlBasePrefix?: string;
  slug: string;
  seriesParentSlugFallback?: string;
}): string {
  const norm = normalizeDestinationConfig(params.destination);
  const cleanSlug = slugifyCurriculumText(params.slug, 90);
  let basePrefix = String(params.urlBasePrefix || "").trim().replace(/\/+$/, "");

  let segment = "";
  if (norm.type === "docs") {
    segment = norm.docsBaseSlug || "study-notes";
    // Avoid /study-notes/study-notes/<slug>/ if user already included docs base slug in urlBasePrefix
    if (basePrefix.toLowerCase().endsWith(`/${segment.toLowerCase()}`)) {
      segment = "";
    }
  } else if (norm.type === "pages") {
    segment = norm.parentPageSlug || (norm.createParentPagePerSeries ? params.seriesParentSlugFallback || "" : "");
    if (segment && basePrefix.toLowerCase().endsWith(`/${segment.toLowerCase()}`)) {
      segment = "";
    }
  } else if (norm.type === "custom" && norm.customPostType) {
    segment = norm.customPostType;
    if (basePrefix.toLowerCase().endsWith(`/${segment.toLowerCase()}`)) {
      segment = "";
    }
  }

  const pathPart = segment ? `/${segment}/${cleanSlug}/` : `/${cleanSlug}/`;
  return basePrefix ? `${basePrefix}${pathPart}` : pathPart;
}

/**
 * Builds the strict parent -> child taxonomy chain for a curriculum unit.
 * For BetterDocs (`docs`) when resourceType is "Study Notes", omits the redundant
 * "Study Notes" top-level term so docs are NOT dumped into a duplicate root bucket
 * ("Study Notes / Study Notes") and attach School Level -> Grade -> Subject -> Strand -> Sub-Strand.
 */
export function buildHierarchyTermChain(params: {
  hierarchy: NotesCurriculumHierarchy;
  strandCode: string;
  strandTitle: string;
  subStrandCode: string;
  subStrandTitle: string;
  isFrontMatter?: boolean;
  destinationType: NotesPublishDestinationType;
}): { name: string; level: string }[] {
  const { hierarchy, destinationType } = params;
  const canonicalStrand = normalizeCanonicalStrand(params.strandCode, params.strandTitle);
  const subStrandLabel = normalizeSubStrandTermName(
    params.subStrandCode,
    params.subStrandTitle,
    params.isFrontMatter
  );

  const resourceType = String(hierarchy.resourceType || "Study Notes").trim();
  const schoolLevel = String(hierarchy.schoolLevel || inferSchoolLevelFromGrade(hierarchy.grade)).trim();
  const grade = normalizeGradeLabel(hierarchy.grade);
  const subject = String(hierarchy.subject || "").trim();

  const chain: { name: string; level: string }[] = [];

  // For BetterDocs (/study-notes/), skip root "Study Notes" term to avoid duplicate "Study Notes / Study Notes" breadcrumbs
  const isDocsStudyNotesRoot =
    destinationType === "docs" && resourceType.toLowerCase() === "study notes";
  if (resourceType && !isDocsStudyNotesRoot) {
    chain.push({ name: resourceType, level: "resourceType" });
  }

  if (schoolLevel) chain.push({ name: schoolLevel, level: "schoolLevel" });
  if (grade) chain.push({ name: grade, level: "grade" });
  if (subject) chain.push({ name: subject, level: "subject" });
  if (canonicalStrand.canonicalLabel) {
    chain.push({ name: canonicalStrand.canonicalLabel, level: "strand" });
  }
  if (subStrandLabel && subStrandLabel !== canonicalStrand.canonicalLabel) {
    chain.push({ name: subStrandLabel, level: "subStrand" });
  }

  // Deduplicate adjacent identical labels case-insensitively
  const deduped: { name: string; level: string }[] = [];
  for (const node of chain) {
    const prev = deduped[deduped.length - 1];
    if (!prev || prev.name.toLowerCase() !== node.name.toLowerCase()) {
      deduped.push(node);
    }
  }
  return deduped;
}
