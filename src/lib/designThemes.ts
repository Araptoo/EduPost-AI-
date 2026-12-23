export type DesignThemeKey =
  | "early_playful"
  | "upper_primary"
  | "stem_modern"
  | "humanities_classic"
  | "academic_college"
  | "savanna_spark";

export type NotesVisualMode = "original_svg" | "hybrid" | "extracted";

export type SubjectGroupKey = "stem" | "humanities" | "creative_technical";

export type GradeTypographyTier =
  | "early_primary"
  | "upper_primary"
  | "junior_secondary"
  | "senior_college";

export interface DesignThemeConfig {
  key: DesignThemeKey;
  label: string;
  layout: "activity_first" | "concept_example" | "reading_analysis";
  page_size: "A4";
  margins_mm: {
    top: number;
    bottom: number;
    left: number;
    right: number;
  };
  fonts: {
    body: string;
    fallback: string;
    size_pt: number;
    line_spacing: number;
  };
  colors: {
    primary: string;
    accent: string;
    tint: string;
  };
  secondaryBySubjectGroup?: Record<SubjectGroupKey, string>;
}

export const DESIGN_THEMES: Record<DesignThemeKey, DesignThemeConfig> = {
  early_playful: {
    key: "early_playful",
    label: "Early Primary (PP1–Grade 3)",
    layout: "activity_first",
    page_size: "A4",
    margins_mm: { top: 18, bottom: 18, left: 18, right: 18 },
    fonts: { body: "Andika", fallback: "Calibri", size_pt: 12, line_spacing: 1.35 },
    colors: { primary: "#1F7A8C", accent: "#F4A261", tint: "#F4F9FA" },
  },
  upper_primary: {
    key: "upper_primary",
    label: "Upper Primary (Grades 4–6)",
    layout: "activity_first",
    page_size: "A4",
    margins_mm: { top: 18, bottom: 18, left: 18, right: 18 },
    fonts: { body: "Calibri", fallback: "Carlito", size_pt: 11, line_spacing: 1.25 },
    colors: { primary: "#2A6F4E", accent: "#E9C46A", tint: "#F3F8F5" },
  },
  stem_modern: {
    key: "stem_modern",
    label: "STEM Modern (Grades 7–12 & College)",
    layout: "concept_example",
    page_size: "A4",
    margins_mm: { top: 18, bottom: 18, left: 18, right: 18 },
    fonts: { body: "Calibri", fallback: "Carlito", size_pt: 10.5, line_spacing: 1.15 },
    colors: { primary: "#1B4965", accent: "#00A8E8", tint: "#F0F5F9" },
  },
  humanities_classic: {
    key: "humanities_classic",
    label: "Humanities Classic (Grades 7–12 & College)",
    layout: "reading_analysis",
    page_size: "A4",
    margins_mm: { top: 18, bottom: 18, left: 18, right: 18 },
    fonts: { body: "Cambria", fallback: "Caladea", size_pt: 10.5, line_spacing: 1.15 },
    colors: { primary: "#5C2A2E", accent: "#C59B27", tint: "#FAF5F5" },
  },
  academic_college: {
    key: "academic_college",
    label: "Academic College / University",
    layout: "reading_analysis",
    page_size: "A4",
    margins_mm: { top: 18, bottom: 18, left: 18, right: 18 },
    fonts: { body: "Times New Roman", fallback: "Liberation Serif", size_pt: 10.5, line_spacing: 1.15 },
    colors: { primary: "#222831", accent: "#3F72AF", tint: "#F5F6F8" },
  },
  savanna_spark: {
    key: "savanna_spark",
    label: "Savanna Spark (Teacher.co.ke Signature)",
    layout: "concept_example",
    page_size: "A4",
    margins_mm: { top: 18, bottom: 18, left: 18, right: 18 },
    fonts: { body: "Calibri", fallback: "Carlito", size_pt: 10.5, line_spacing: 1.2 },
    colors: { primary: "#0F4C5C", accent: "#F59E0B", tint: "#F0F9FA" },
    secondaryBySubjectGroup: {
      stem: "#10B981",
      humanities: "#D97706",
      creative_technical: "#0891B2",
    },
  },
};

export const DESIGN_THEME_LIST: DesignThemeConfig[] = Object.values(DESIGN_THEMES);

export function resolveSubjectGroup(subject?: string): SubjectGroupKey {
  const s = String(subject || "").toLowerCase();
  if (
    /\b(pre-?technical|art|craft|music|home\s*science|fine\s*art|performing|visual\s*art|drama|theatre|design|fashion|textile|hospitality|catering)\b/.test(
      s
    )
  ) {
    return "creative_technical";
  }
  if (
    /\b(business|history|geography|geo|cre|ire|hre|christian|islamic|hindu|religious|english|kiswahili|fasihi|literature|social|civic|government|law|philosophy|french|german|arabic|humanities|life\s*skills)\b/.test(
      s
    )
  ) {
    return "humanities";
  }
  return "stem";
}

export function resolveThemeSecondaryHex(theme: DesignThemeConfig, subject?: string): string {
  if (theme.secondaryBySubjectGroup) {
    const group = resolveSubjectGroup(subject);
    return stripHash(theme.secondaryBySubjectGroup[group], stripHash(theme.colors.accent, "F59E0B"));
  }
  return stripHash(theme.colors.accent, "00A8E8");
}

export function getLevelTypography(grade?: string): {
  fontPt: number;
  lineSpacing: number;
  tier: GradeTypographyTier;
} {
  const g = String(grade || "").toLowerCase();
  if (/\b(pp\s*[012]|pre-?primary|grade\s*[123]\b|ecd|foundation|lower\s*primary)\b/.test(g)) {
    return { fontPt: 12, lineSpacing: 1.35, tier: "early_primary" };
  }
  if (/\bgrade\s*[456]\b/.test(g) || /\bupper\s*primary\b/.test(g)) {
    return { fontPt: 11, lineSpacing: 1.25, tier: "upper_primary" };
  }
  if (/\bgrade\s*[789]\b/.test(g) || /\bjunior\s*(school|secondary)\b/.test(g)) {
    return { fontPt: 10.5, lineSpacing: 1.2, tier: "junior_secondary" };
  }
  return { fontPt: 10.5, lineSpacing: 1.15, tier: "senior_college" };
}

export function autoSelectDesignTheme(grade?: string, subject?: string): DesignThemeKey {
  const g = String(grade || "").toLowerCase();
  const s = String(subject || "").toLowerCase();

  if (/\b(pp\s*[012]|pre-?primary|grade\s*[123]\b|ecd|foundation)\b/.test(g)) {
    return "early_playful";
  }
  if (/\bgrade\s*[456]\b/.test(g) || /\bupper\s*primary\b/.test(g)) {
    return "upper_primary";
  }

  const isStem =
    /\b(math|mathematic|chem|physic|bio|science|integrated science|agriculture|agri|computer|coding|ict|engineering|technical|aviation|electricity|power|building|woodwork|metalwork|stem|health|nutrition|home science|statistics|calculus|accounting|economics)\b/.test(
      s
    );
  const isHumanities =
    /\b(business|english|kiswahili|fasihi|literature|history|government|cre|ire|hre|christian|islamic|hindu|religious|social|geography|geo|civic|philosophy|law|french|german|arabic|music|art|design|drama|theatre|media|communication|humanities|life skills)\b/.test(
      s
    );

  if (isStem) {
    return "stem_modern";
  }
  if (isHumanities) {
    return "humanities_classic";
  }
  const isCollege =
    /\b(college|university|diploma|certificate|tvet|kmtc|degree|undergrad|masters|phd|year\s*[1-4]|semester|module|kicd\s*tvet)\b/.test(
      g
    );
  return isCollege ? "academic_college" : "stem_modern";
}

export function resolveDesignTheme(
  themeKey?: string,
  grade?: string,
  subject?: string
): DesignThemeConfig {
  const normalized = String(themeKey || "").trim() as DesignThemeKey;
  if (normalized && normalized !== ("auto" as any) && Object.prototype.hasOwnProperty.call(DESIGN_THEMES, normalized)) {
    return DESIGN_THEMES[normalized];
  }
  return DESIGN_THEMES[autoSelectDesignTheme(grade, subject)];
}

export function resolveExportTheme(
  selectedThemeOverride?: string,
  grade?: string,
  subject?: string
): {
  selectedThemeOverride: string;
  resolvedThemeId: DesignThemeKey;
  theme: DesignThemeConfig;
  secondaryHex: string;
  fontPt: number;
  lineSpacing: number;
  levelTier: GradeTypographyTier;
} {
  const raw = String(selectedThemeOverride || "auto").trim();
  const isExplicitTheme =
    raw !== "" &&
    raw !== "auto" &&
    Object.prototype.hasOwnProperty.call(DESIGN_THEMES, raw);
  const resolvedThemeId: DesignThemeKey = isExplicitTheme
    ? (raw as DesignThemeKey)
    : autoSelectDesignTheme(grade, subject);
  const theme = DESIGN_THEMES[resolvedThemeId];
  const secondaryHex = resolveThemeSecondaryHex(theme, subject);
  const { fontPt, lineSpacing, tier } = getLevelTypography(grade);
  return {
    selectedThemeOverride: isExplicitTheme ? raw : "auto",
    resolvedThemeId,
    theme,
    secondaryHex,
    fontPt,
    lineSpacing,
    levelTier: tier,
  };
}

export function stripHash(hex: string, fallback = "1B4965"): string {
  const clean = String(hex || "").trim().replace(/^#/, "");
  return /^[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : fallback;
}

export function getThemeCssVars(theme: DesignThemeConfig, subject?: string): Record<string, string> {
  return {
    "--edu-primary": theme.colors.primary,
    "--edu-accent": theme.colors.accent,
    "--edu-tint": theme.colors.tint,
    "--edu-secondary": `#${resolveThemeSecondaryHex(theme, subject)}`,
  };
}
