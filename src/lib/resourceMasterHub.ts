import { ArticleDraft, CommunitySocialLinks, PublishedCatalogEntry, ResourceFile, WPSite } from "../types";
import { buildCommunityCtaHtml, replaceOrInjectCommunityCtaHtml } from "./socialLinks";
import { isLivePublishedPermalink } from "./publishedCatalog";

export type MasterHubLayoutMode = "pages_grid" | "files_table" | "combined";

export interface MasterHubSubjectEntry {
  draftId: string;
  title: string;
  subject: string;
  grade: string;
  term: string;
  year: string;
  category: string;
  publishedUrl: string;
  isLivePublished: boolean;
  files: ResourceFile[];
}

function escapeHtml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const KNOWN_SUBJECTS = [
  "Integrated Science",
  "Business Studies",
  "Computer Studies",
  "Home Science",
  "Social Studies",
  "Creative Arts",
  "Christian Religious Education",
  "Islamic Religious Education",
  "Pre-Technical Studies",
  "Agriculture and Nutrition",
  "Physical Education",
  "Sports and Recreation",
  "Environmental Activities",
  "Mathematical Activities",
  "English Activities",
  "Kiswahili Activities",
  "Community Service Learning",
  "General Science",
  "Building Construction",
  "Power Mechanics",
  "Wood Technology",
  "Metal Technology",
  "Electrical Technology",
  "Marine and Fisheries",
  "Aviation Technology",
  "Drawing and Design",
  "Applied Agriculture",
  "Fine Arts",
  "Music and Dance",
  "Theatre and Film",
  "Literature in English",
  "Fasihi ya Kiswahili",
  "Kenya Sign Language",
  "Mathematics",
  "Agriculture",
  "Geography",
  "Chemistry",
  "Biology",
  "Physics",
  "Kiswahili",
  "History",
  "English",
  "French",
  "German",
  "Arabic",
  "Mandarin",
  "CRE",
  "IRE",
  "HRE",
];

export function extractSubjectFromDraft(draft: ArticleDraft): string {
  const active = (draft.versions || []).find((v) => v.id === draft.activeVersionId) || (draft.versions || [])[0];
  const fileSubjects = (active?.resourceData?.files || [])
    .map((f) => String(f.subject || "").trim())
    .filter(Boolean);
  if (fileSubjects.length > 0) {
    const counts = new Map<string, number>();
    for (const s of fileSubjects) {
      counts.set(s, (counts.get(s) || 0) + 1);
    }
    const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (top) return top;
  }

  const title = String(active?.title || "").trim();
  const titleLower = title.toLowerCase();
  for (const subj of KNOWN_SUBJECTS) {
    const escaped = subj.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`, "i").test(titleLower)) {
      return subj;
    }
  }

  // Fallback: strip common boiler words (years, grades, notes, download, term)
  const cleaned = title
    .replace(/\b20\d{2}\b/gi, "")
    .replace(/\b(download|free|cbc|grade\s*\d+|form\s*\d+|pp\s*[0-2]|term\s*[1-3]|notes|assessments?|exams?|schemes?\s+of\s+work|lesson\s+plans?|revision\s+materials?|complete|all\s+subjects|updated)\b/gi, "")
    .replace(/[-–|:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned || title || "Subject Resource";
}

function mostCommonValue(values: (string | undefined)[]): string {
  const counts = new Map<string, number>();
  for (const raw of values) {
    const v = String(raw || "").trim();
    if (!v) continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
}

export function extractMasterHubEntries(
  selectedDrafts: ArticleDraft[],
  catalog: PublishedCatalogEntry[] = []
): MasterHubSubjectEntry[] {
  const catalogByPostId = new Map<string, PublishedCatalogEntry>();
  const catalogByTitle = new Map<string, PublishedCatalogEntry>();
  for (const c of catalog) {
    if (!isLivePublishedPermalink(c.url)) continue;
    if (c.wpPostId) catalogByPostId.set(`${c.siteId || ""}::${c.wpPostId}`, c);
    catalogByTitle.set(c.title.trim().toLowerCase(), c);
  }

  return selectedDrafts
    .map((draft) => {
      const active = (draft.versions || []).find((v) => v.id === draft.activeVersionId) || (draft.versions || [])[0];
      const title = String(active?.title || "Untitled Resource").trim();
      const rd = active?.resourceData;
      const subject = extractSubjectFromDraft(draft);

      const candidateUrls = [
        active?.publishedUrl,
        draft.publishedUrl,
        ...(draft.versions || []).map((v) => v.publishedUrl),
        active?.wpPostId && (active?.targetSiteId || draft.targetSiteId)
          ? catalogByPostId.get(`${active?.targetSiteId || draft.targetSiteId}::${active.wpPostId}`)?.url
          : undefined,
        catalogByTitle.get(title.toLowerCase())?.url,
      ];
      const liveUrl = candidateUrls.find((u) => isLivePublishedPermalink(u)) || "";

      return {
        draftId: draft.id,
        title,
        subject,
        grade: rd?.grade || draft.notesHierarchy?.grade || "",
        term: rd?.term || "",
        year: rd?.year || "",
        category: rd?.category || "Notes",
        publishedUrl: liveUrl,
        isLivePublished: Boolean(liveUrl),
        files: Array.isArray(rd?.files) ? rd.files : [],
      };
    })
    .sort((a, b) => a.subject.localeCompare(b.subject) || a.title.localeCompare(b.title));
}

export function suggestMasterHubTitle(selectedDrafts: ArticleDraft[]): string {
  if (!selectedDrafts || selectedDrafts.length === 0) {
    return "All Subjects Resource Hub";
  }
  const metas = selectedDrafts.map((d) => {
    const active = (d.versions || []).find((v) => v.id === d.activeVersionId) || (d.versions || [])[0];
    return active?.resourceData;
  });

  const year = mostCommonValue(metas.map((m) => m?.year));
  const grade = mostCommonValue(metas.map((m) => m?.grade));
  const category = mostCommonValue(metas.map((m) => m?.category)) || "Notes";
  const terms = Array.from(new Set(metas.map((m) => (m?.term || "").trim()).filter(Boolean)));
  const termPart = terms.length === 1 ? ` (${terms[0]})` : "";

  const parts = [year, grade, category].filter(Boolean);
  if (parts.length === 0) {
    return "Complete Resource Directory – All Subjects";
  }
  return `${parts.join(" ")}${termPart} – All Subjects`;
}

export function buildMasterResourceHubHtml(params: {
  title: string;
  introParagraphs?: string[];
  entries: MasterHubSubjectEntry[];
  layoutMode: MasterHubLayoutMode;
  communityLinks?: CommunitySocialLinks | null;
  site?: WPSite | null;
  relatedLinksHtml?: string;
}): {
  title: string;
  html: string;
  excerpt: string;
  seoKeywords: string[];
  tags: string[];
  categories: string[];
  totalFiles: number;
  subjectCount: number;
  publishedPageCount: number;
  unpublishedCount: number;
} {
  const {
    title,
    introParagraphs,
    entries,
    layoutMode,
    communityLinks,
    site,
    relatedLinksHtml = "",
  } = params;

  const cleanTitle = title.trim() || "All Subjects Resource Hub";
  const totalFiles = entries.reduce((sum, e) => sum + e.files.length, 0);
  const publishedPageCount = entries.filter((e) => e.isLivePublished).length;
  const unpublishedCount = entries.length - publishedPageCount;

  const commonYear = mostCommonValue(entries.map((e) => e.year));
  const commonGrade = mostCommonValue(entries.map((e) => e.grade));
  const commonCategory = mostCommonValue(entries.map((e) => e.category)) || "Notes";
  const subjectNames = Array.from(new Set(entries.map((e) => e.subject).filter(Boolean)));
  const siteName = site?.name?.trim() || "";

  const resolvedIntro =
    introParagraphs && introParagraphs.length > 0
      ? introParagraphs
      : [
          `Access verified ${[commonYear, commonGrade, commonCategory].filter(Boolean).join(" ") || "curriculum"} resources organized neatly by subject in one central directory${siteName ? ` on ${siteName}` : ""}. Below you will find ${entries.length} subject collection${entries.length === 1 ? "" : "s"} covering ${subjectNames.slice(0, 6).join(", ")}${subjectNames.length > 6 ? `, and ${subjectNames.length - 6} more subjects` : ""}.`,
          layoutMode === "pages_grid"
            ? `Select any subject card below to open its dedicated download page with curriculum summaries and direct file downloads.`
            : layoutMode === "files_table"
              ? `Use the subject table below to download all ${totalFiles} verified files (${entries.map((e) => e.subject).slice(0, 4).join(", ")}) directly without switching pages.`
              : `Browse the Subject Directory Cards to visit any dedicated subject page, or use the Complete Subject Files Table below to download any of the ${totalFiles} uploaded files directly.`,
        ];

  const introHtml = resolvedIntro
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join("\n");

  const summaryStripHtml = `<div style="margin:18px 0;padding:14px 18px;border-radius:10px;background:#f1f5f9;border:1px solid #e2e8f0;display:flex;flex-wrap:wrap;gap:14px;font-size:14px;color:#1e293b;">
  <span><strong>Subjects Covered:</strong> ${entries.length}</span>
  <span><strong>Total Files:</strong> ${totalFiles}</span>${
    commonGrade ? `\n  <span><strong>Level:</strong> ${escapeHtml(commonGrade)}</span>` : ""
  }${commonYear ? `\n  <span><strong>Year:</strong> ${escapeHtml(commonYear)}</span>` : ""}
</div>`;

  // Section 1: Subject Directory Cards linking to individual subject download pages
  let pagesGridHtml = "";
  if (layoutMode === "pages_grid" || layoutMode === "combined") {
    const cards = entries
      .map((entry) => {
        const metaParts = [entry.grade, entry.term, entry.year, `${entry.files.length} file${entry.files.length === 1 ? "" : "s"}`]
          .filter(Boolean)
          .join(" · ");
        const actionHtml = entry.isLivePublished
          ? `<a href="${escapeHtml(entry.publishedUrl)}" style="display:inline-block;margin-top:10px;padding:7px 13px;border-radius:7px;background:#0f172a;color:#ffffff;font-size:13px;font-weight:700;text-decoration:none;">Open ${escapeHtml(entry.subject)} Page &rarr;</a>`
          : `<span style="display:inline-block;margin-top:10px;padding:5px 10px;border-radius:6px;background:#fef3c7;color:#92400e;font-size:12px;font-weight:700;">Draft Page (Publish to Link)</span>`;

        const titleHtml = entry.isLivePublished
          ? `<a href="${escapeHtml(entry.publishedUrl)}" style="color:#0369a1;font-weight:700;text-decoration:none;">${escapeHtml(entry.title)}</a>`
          : `<span style="color:#0f172a;font-weight:700;">${escapeHtml(entry.title)}</span>`;

        return `    <div class="eduauto-subject-card" style="padding:16px;border-radius:12px;background:#ffffff;border:1px solid #cbd5e1;display:flex;flex-direction:column;justify-content:space-between;">
      <div>
        <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.05em;color:#0284c7;margin-bottom:4px;">${escapeHtml(entry.subject)}</div>
        <h3 style="margin:0 0 6px 0;font-size:16px;line-height:1.35;">${titleHtml}</h3>
        <div style="font-size:12px;color:#64748b;">${escapeHtml(metaParts)}</div>
      </div>
      <div>${actionHtml}</div>
    </div>`;
      })
      .join("\n");

    pagesGridHtml = `<section class="eduauto-master-pages-grid" style="margin:26px 0;">
  <h2>Subject Directory – Individual Download Pages</h2>
  <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px;margin-top:14px;">
${cards}
  </div>
</section>`;
  }

  // Section 2: Master Files Table grouped by Subject with direct file download links
  let filesTableHtml = "";
  if (layoutMode === "files_table" || layoutMode === "combined") {
    const rows: string[] = [];
    for (const entry of entries) {
      if (entry.files.length === 0) {
        rows.push(`      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:700;color:#0f172a;">${escapeHtml(entry.subject)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">${escapeHtml(entry.title)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;text-transform:uppercase;font-size:12px;color:#475569;">PAGE</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">${
          entry.isLivePublished
            ? `<a href="${escapeHtml(entry.publishedUrl)}" style="color:#0284c7;font-weight:700;">Open Subject Page</a>`
            : `<span style="color:#64748b;">No files attached</span>`
        }</td>
      </tr>`);
        continue;
      }

      for (const file of entry.files) {
        const cleanFileUrl = String(file.url || "").trim();
        const isValidDownload = /^https?:\/\//i.test(cleanFileUrl);
        const fileSubject = (file.subject || entry.subject).trim();
        const downloadCell = isValidDownload
          ? `<a href="${escapeHtml(cleanFileUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:5px 11px;border-radius:6px;background:#0284c7;color:#ffffff;font-size:12px;font-weight:700;text-decoration:none;">Download</a>`
          : entry.isLivePublished
            ? `<a href="${escapeHtml(entry.publishedUrl)}" style="color:#0284c7;font-weight:700;">View Subject Page</a>`
            : `<span style="color:#64748b;font-size:12px;">Pending URL</span>`;

        rows.push(`      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:700;color:#0f172a;">${escapeHtml(fileSubject)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">${escapeHtml(file.name || entry.title)}${
          entry.isLivePublished
            ? ` <span style="font-size:12px;color:#64748b;">(<a href="${escapeHtml(entry.publishedUrl)}" style="color:#0369a1;">Subject Page</a>)</span>`
            : ""
        }</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;text-transform:uppercase;font-size:12px;font-weight:700;color:#475569;">${escapeHtml((file.format || "pdf").toUpperCase())}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;white-space:nowrap;">${downloadCell}</td>
      </tr>`);
      }
    }

    filesTableHtml = `<section class="eduauto-master-files-table" style="margin:28px 0;">
  <h2>Complete Subject Files &amp; Direct Downloads (${totalFiles} Files)</h2>
  <div style="overflow-x:auto;border:1px solid #cbd5e1;border-radius:10px;background:#ffffff;margin-top:12px;">
    <table style="width:100%;border-collapse:collapse;font-size:14px;text-align:left;">
      <thead>
        <tr style="background:#f8fafc;border-bottom:2px solid #cbd5e1;">
          <th style="padding:11px 12px;font-weight:700;color:#0f172a;">Subject</th>
          <th style="padding:11px 12px;font-weight:700;color:#0f172a;">Resource Title</th>
          <th style="padding:11px 12px;font-weight:700;color:#0f172a;">Format</th>
          <th style="padding:11px 12px;font-weight:700;color:#0f172a;">Download</th>
        </tr>
      </thead>
      <tbody>
${rows.join("\n")}
      </tbody>
    </table>
  </div>
</section>`;
  }

  let bodyHtml = [introHtml, summaryStripHtml, pagesGridHtml, filesTableHtml]
    .filter(Boolean)
    .join("\n\n");

  const ctaHtml = buildCommunityCtaHtml(communityLinks, siteName);
  bodyHtml = replaceOrInjectCommunityCtaHtml(bodyHtml, ctaHtml);

  if (relatedLinksHtml.trim()) {
    bodyHtml = `${bodyHtml}\n\n${relatedLinksHtml.trim()}`;
  }

  const cleanExcerptBase = `${commonYear ? `${commonYear} ` : ""}${commonGrade ? `${commonGrade} ` : ""}${commonCategory} for all ${entries.length} subjects (${subjectNames.slice(0, 5).join(", ")}) with ${totalFiles} verified downloads.`;
  const excerpt = cleanExcerptBase.length > 158 ? `${cleanExcerptBase.slice(0, 155).trim()}...` : cleanExcerptBase;

  const keywords = Array.from(
    new Set(
      [
        cleanTitle,
        `${commonGrade} ${commonCategory} All Subjects`.trim(),
        `${commonYear} ${commonGrade} ${commonCategory}`.trim(),
        ...subjectNames.slice(0, 7).map((s) => `${commonGrade} ${s} ${commonCategory}`.trim()),
      ].filter(Boolean)
    )
  ).slice(0, 10);

  const tags = Array.from(
    new Set(
      [commonGrade, commonYear, commonCategory, "All Subjects", ...subjectNames.slice(0, 6)].filter(Boolean)
    )
  );

  const categories = Array.from(new Set([commonCategory, commonGrade].filter(Boolean)));

  return {
    title: cleanTitle,
    html: bodyHtml,
    excerpt,
    seoKeywords: keywords,
    tags,
    categories,
    totalFiles,
    subjectCount: entries.length,
    publishedPageCount,
    unpublishedCount,
  };
}
