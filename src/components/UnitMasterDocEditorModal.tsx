import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode,
  FileText,
  History,
  Image as ImageIcon,
  Layers,
  Library,
  Loader2,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Volume2,
  Wand2,
  X,
} from "lucide-react";
import {
  DiagramLibraryEntry,
  DryRunDiagramProposal,
  HybridDiagramType,
  MasterDocJson,
  NotesGenerationJob,
  NotesGenerationUnitResult,
} from "../types";
import {
  approveDryRunDiagramsApi,
  editUnitSectionInPlaceApi,
  ensureUnitMasterDocApi,
  exportUnitZeroTokenFormatApi,
  listDiagramLibraryApi,
  restoreUnitVersionApi,
  retryFailedUnitSectionsApi,
  runPreflightLintApi,
} from "../lib/notesSync";

interface UnitMasterDocEditorModalProps {
  job: NotesGenerationJob;
  unit: NotesGenerationUnitResult;
  userId: string;
  isSuperAdmin: boolean;
  selectedThemeOverride: string;
  onJobUpdated: (job: NotesGenerationJob, updatedUnit: NotesGenerationUnitResult) => void;
  onClose: () => void;
}

function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export default function UnitMasterDocEditorModal({
  job,
  unit,
  userId,
  isSuperAdmin,
  selectedThemeOverride,
  onJobUpdated,
  onClose,
}: UnitMasterDocEditorModalProps) {
  const [masterDoc, setMasterDoc] = useState<MasterDocJson | undefined>(unit.masterDoc);
  const [loadingMaster, setLoadingMaster] = useState(!unit.masterDoc);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [noticeMsg, setNoticeMsg] = useState("");
  const [selectedVersionId, setSelectedVersionId] = useState<string>("");

  // Library modal / picker state
  const [libraryEntries, setLibraryEntries] = useState<DiagramLibraryEntry[]>([]);
  const [activeLibrarySectionId, setActiveLibrarySectionId] = useState<string | null>(null);

  // Add / Edit diagram inline form state
  const [diagramFormState, setDiagramFormState] = useState<{
    sectionId: string;
    mode: "add" | "edit";
    diagramId?: string;
    title: string;
    diagramType: HybridDiagramType;
    imagePrompt: string;
    stepsText: string;
    keyPoint: string;
  } | null>(null);

  // Difficulty mix prompt per section
  const [difficultySectionId, setDifficultySectionId] = useState<string | null>(null);
  const [difficultyMixInput, setDifficultyMixInput] = useState("2 Easy, 2 Moderate, 2 Challenging");
  const [customNotesBySection, setCustomNotesBySection] = useState<Record<string, string>>({});

  // Dry-run proposals state
  const [dryRunProposals, setDryRunProposals] = useState<DryRunDiagramProposal[]>(
    () => unit.dryRunDiagrams || []
  );

  // Printable Study Guide HTML preview state (zero window.open)
  const [printHtmlPreview, setPrintHtmlPreview] = useState<string | null>(null);
  const printIframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    setDryRunProposals(unit.dryRunDiagrams || []);
  }, [unit.dryRunDiagrams]);

  useEffect(() => {
    let mounted = true;
    const init = async () => {
      if (!unit.masterDoc) {
        try {
          setLoadingMaster(true);
          const res = await ensureUnitMasterDocApi({
            jobId: job.id,
            unitId: unit.unitId,
            userId,
            isSuperAdmin,
          });
          if (!mounted) return;
          setMasterDoc(res.masterDoc);
          onJobUpdated(res.job, res.unit);
        } catch (err: any) {
          if (mounted) setErrorMsg(err?.message || "Failed to load master_doc.json.");
        } finally {
          if (mounted) setLoadingMaster(false);
        }
      } else {
        setMasterDoc(unit.masterDoc);
        setLoadingMaster(false);
      }

      const lib = await listDiagramLibraryApi(job.hierarchy?.subject || job.subject).catch(() => []);
      if (mounted) setLibraryEntries(lib);
    };
    init();
    return () => {
      mounted = false;
    };
  }, [job.id, unit.unitId]);

  const lintReport = unit.lintReport;

  const failedSubSections = useMemo(
    () => (unit.subSections || []).filter((s) => s.status === "error" || s.status === "pending"),
    [unit.subSections]
  );

  const handleRetryFailedSections = async () => {
    try {
      setBusyAction("retry_failed_sections");
      setErrorMsg("");
      setNoticeMsg("");
      const res = await retryFailedUnitSectionsApi({
        jobId: job.id,
        unitId: unit.unitId,
        userId,
        isSuperAdmin,
      });
      if (res.unit?.masterDoc) {
        setMasterDoc(res.unit.masterDoc);
      }
      onJobUpdated(res.job, res.unit);
      setNoticeMsg(
        res.remainingErrors > 0
          ? `Resumed ${res.retriedCount} section(s), but ${res.remainingErrors} still need retry (check API quota/daily limit in Settings).`
          : `Successfully resumed and repaired all ${res.retriedCount} incomplete section(s)!`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to resume incomplete sections.");
    } finally {
      setBusyAction(null);
    }
  };

  const versions = useMemo(() => {
    return (masterDoc?.version_history || []).slice().reverse();
  }, [masterDoc?.version_history]);

  const handleInPlaceSectionAction = async (
    sectionId: string,
    action:
      | "rewrite_simplify"
      | "add_kenyan_example"
      | "fix_expand"
      | "regenerate_qa"
      | "change_difficulty_mix"
      | "add_diagram"
      | "edit_diagram"
      | "reuse_diagram",
    extra?: {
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
    }
  ) => {
    setBusyAction(`${sectionId}:${action}`);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const res = await editUnitSectionInPlaceApi({
        jobId: job.id,
        unitId: unit.unitId,
        userId,
        isSuperAdmin,
        sectionId,
        action,
        customInstruction: customNotesBySection[sectionId]?.trim() || undefined,
        difficultyMix: extra?.difficultyMix,
        diagramPayload: extra?.diagramPayload,
      });
      setMasterDoc(res.unit.masterDoc);
      onJobUpdated(res.job, res.unit);
      setNoticeMsg(`Updated section cleanly (${action.replace(/_/g, " ")}). Saved previous snapshot to Version History.`);
      setDiagramFormState(null);
      setActiveLibrarySectionId(null);
      setDifficultySectionId(null);
    } catch (err: any) {
      setErrorMsg(err?.message || "Section edit failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreVersion = async () => {
    if (!selectedVersionId) return;
    setBusyAction("restore_version");
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const res = await restoreUnitVersionApi({
        jobId: job.id,
        unitId: unit.unitId,
        versionId: selectedVersionId,
        userId,
        isSuperAdmin,
      });
      setMasterDoc(res.unit.masterDoc);
      onJobUpdated(res.job, res.unit);
      setNoticeMsg("Restored selected snapshot version cleanly.");
      setSelectedVersionId("");
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to restore snapshot.");
    } finally {
      setBusyAction(null);
    }
  };

  const handlePreflightLint = async (repair: boolean) => {
    setBusyAction(repair ? "lint_repair" : "lint_check");
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const res = await runPreflightLintApi({
        jobId: job.id,
        unitId: unit.unitId,
        userId,
        isSuperAdmin,
        repair,
      });
      setMasterDoc(res.unit.masterDoc);
      onJobUpdated(res.job, res.unit);
      setNoticeMsg(
        repair
          ? "Completed deterministic cleanup & targeted repair."
          : `Preflight linter checked (${res.unit.lintReport?.errorCount || 0} errors, ${
              res.unit.lintReport?.warningCount || 0
            } warnings).`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Preflight lint failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleZeroTokenExport = async (
    format: "questions_docx" | "marking_docx" | "tts_txt" | "tts_md" | "print_html" | "master_json"
  ) => {
    setBusyAction(`export:${format}`);
    setErrorMsg("");
    try {
      const { blob, fileName } = await exportUnitZeroTokenFormatApi({
        jobId: job.id,
        unitId: unit.unitId,
        userId,
        isSuperAdmin,
        format,
        selectedThemeOverride,
      });
      if (format === "print_html") {
        const htmlText = await blob.text();
        setPrintHtmlPreview(htmlText);
        setNoticeMsg("Printable study guide ready ($0.00 LLM tokens).");
      } else {
        triggerBlobDownload(blob, fileName);
        setNoticeMsg(`Exported ${fileName} at $0.00 LLM cost.`);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Export failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveDryRun = async () => {
    setBusyAction("dry_run_approve");
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const res = await approveDryRunDiagramsApi({
        jobId: job.id,
        unitId: unit.unitId,
        userId,
        isSuperAdmin,
        proposals: dryRunProposals,
      });
      setMasterDoc(res.unit.masterDoc);
      onJobUpdated(res.job, res.unit);
      setNoticeMsg("Generated approved diagrams and inserted them inline into your document.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to generate dry-run diagrams.");
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <div className="bg-card border border-border rounded-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border flex flex-wrap items-start justify-between gap-3 bg-muted/20">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono font-bold text-primary">master_doc.json</span>
              <span>·</span>
              <span>{masterDoc?.metadata.level || job.level}</span>
              <span>·</span>
              <span>{masterDoc?.metadata.subject || job.subject}</span>
              {versions.length > 0 && (
                <>
                  <span>·</span>
                  <span className="tabular-nums">{versions.length} snapshot(s) saved</span>
                </>
              )}
            </div>
            <h2 className="text-base sm:text-lg font-bold text-foreground truncate">
              {unit.subStrandCode} {unit.title} — In-Place Studio &amp; Zero-Token Re-Exporter
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {versions.length > 0 && (
              <div className="flex items-center gap-1.5 bg-background border border-border rounded-lg px-2 py-1">
                <History className="w-3.5 h-3.5 text-muted-foreground" />
                <select
                  value={selectedVersionId}
                  onChange={(e) => setSelectedVersionId(e.target.value)}
                  className="text-xs bg-transparent text-foreground focus:outline-none max-w-[180px]"
                  aria-label="Restore snapshot version"
                >
                  <option value="">Undo / Restore Version...</option>
                  {versions.map((v) => (
                    <option key={v.versionId} value={v.versionId}>
                      {v.label} ({new Date(v.createdAt).toLocaleTimeString()})
                    </option>
                  ))}
                </select>
                {selectedVersionId && (
                  <button
                    type="button"
                    onClick={handleRestoreVersion}
                    disabled={Boolean(busyAction)}
                    className="px-2 py-0.5 text-[11px] font-semibold bg-primary text-primary-foreground rounded flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Restore
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-2 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground"
              aria-label="Close Studio"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Zero-Token Multi-Format Export Strip */}
        <div className="px-5 py-2.5 border-b border-border bg-background flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mr-1">
            Zero-Token Re-Exporter ($0):
          </span>
          <button
            type="button"
            onClick={() => handleZeroTokenExport("questions_docx")}
            disabled={Boolean(busyAction)}
            className="px-2.5 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border flex items-center gap-1.5 disabled:opacity-50"
          >
            <FileText className="w-3.5 h-3.5 text-primary" />
            Questions-Only .DOCX
          </button>
          <button
            type="button"
            onClick={() => handleZeroTokenExport("marking_docx")}
            disabled={Boolean(busyAction)}
            className="px-2.5 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border flex items-center gap-1.5 disabled:opacity-50"
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            With Marking Scheme .DOCX
          </button>
          <button
            type="button"
            onClick={() => handleZeroTokenExport("print_html")}
            disabled={Boolean(busyAction)}
            className="px-2.5 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border flex items-center gap-1.5 disabled:opacity-50"
          >
            <Printer className="w-3.5 h-3.5 text-amber-600" />
            Print / Save PDF
          </button>
          <button
            type="button"
            onClick={() => handleZeroTokenExport("tts_txt")}
            disabled={Boolean(busyAction)}
            className="px-2.5 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border flex items-center gap-1.5 disabled:opacity-50"
          >
            <Volume2 className="w-3.5 h-3.5 text-sky-600" />
            Audio Script (.TXT)
          </button>
          <button
            type="button"
            onClick={() => handleZeroTokenExport("tts_md")}
            disabled={Boolean(busyAction)}
            className="px-2.5 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border flex items-center gap-1.5 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-sky-600" />
            Clean .MD
          </button>
          <button
            type="button"
            onClick={() => handleZeroTokenExport("master_json")}
            disabled={Boolean(busyAction)}
            className="px-2.5 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border flex items-center gap-1.5 disabled:opacity-50"
          >
            <FileCode className="w-3.5 h-3.5 text-muted-foreground" />
            master_doc.json
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/25 text-xs text-destructive">
              {errorMsg}
            </div>
          )}
          {noticeMsg && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300">
              {noticeMsg}
            </div>
          )}

          {failedSubSections.length > 0 && (
            <div className="p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 text-xs">
                <p className="font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {failedSubSections.length} incomplete / failed section(s) detected (starting at{" "}
                  <span className="font-mono">
                    {failedSubSections[0].code} {failedSubSections[0].title}
                  </span>
                  )
                </p>
                <p className="text-muted-foreground">
                  Resume from where generation stopped without overwriting completed sections.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRetryFailedSections}
                disabled={Boolean(busyAction)}
                className="px-4 py-2 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-xl flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                {busyAction === "retry_failed_sections" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                {busyAction === "retry_failed_sections"
                  ? "Resuming..."
                  : `Resume Failed Sections (${failedSubSections.length})`}
              </button>
            </div>
          )}

          {/* Local Preflight Linter & Arithmetic Verifier */}
          <div className="p-4 rounded-xl border border-border bg-muted/20 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                {lintReport?.passed ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                )}
                <span>
                  Local Preflight Linter &amp; Arithmetic Verifier ($0):{" "}
                  {lintReport
                    ? `${lintReport.errorCount} errors · ${lintReport.warningCount} warnings`
                    : "Not scanned yet"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handlePreflightLint(false)}
                  disabled={Boolean(busyAction)}
                  className="px-3 py-1.5 text-xs font-medium bg-background hover:bg-muted text-foreground border border-border rounded-lg flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busyAction === "lint_check" ? "animate-spin" : ""}`} />
                  Scan ($0)
                </button>
                <button
                  type="button"
                  onClick={() => handlePreflightLint(true)}
                  disabled={Boolean(busyAction)}
                  className="px-3 py-1.5 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-lg flex items-center gap-1.5 disabled:opacity-50"
                >
                  {busyAction === "lint_repair" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="w-3.5 h-3.5" />
                  )}
                  Auto-Fix Issues
                </button>
              </div>
            </div>

            {lintReport && lintReport.issues.length > 0 && (
              <ul className="space-y-1.5 text-xs">
                {lintReport.issues.map((issue) => (
                  <li
                    key={issue.id}
                    className={`px-3 py-1.5 rounded-lg border ${
                      issue.severity === "error"
                        ? "bg-destructive/10 border-destructive/20 text-destructive"
                        : "bg-amber-500/10 border-amber-500/20 text-amber-800 dark:text-amber-300"
                    }`}
                  >
                    <strong className="uppercase text-[10px] mr-1.5">[{issue.category}]</strong>
                    {issue.message}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Dry-Run Diagram Approval Queue (if unit was generated in Dry-Run mode) */}
          {dryRunProposals.length > 0 && (
            <div className="p-4 rounded-xl border border-amber-500/35 bg-amber-500/5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-amber-500" />
                    Dry-Run Diagram Review ({dryRunProposals.filter((p) => p.approved).length}/
                    {dryRunProposals.length} selected)
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Inspect planned visuals, edit prompts or switch types before drawing PNG/Image assets. Library matches cost $0.00!
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleApproveDryRun}
                  disabled={Boolean(busyAction)}
                  className="px-4 py-2 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-xl flex items-center gap-1.5 disabled:opacity-50"
                >
                  {busyAction === "dry_run_approve" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ImageIcon className="w-3.5 h-3.5" />
                  )}
                  Approve &amp; Generate Selected
                </button>
              </div>

              <div className="space-y-2.5">
                {dryRunProposals.map((p, idx) => (
                  <div
                    key={p.anchorId}
                    className="p-3 rounded-xl bg-background border border-border space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 font-semibold text-foreground cursor-pointer">
                        <input
                          type="checkbox"
                          checked={p.approved}
                          onChange={(e) =>
                            setDryRunProposals((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, approved: e.target.checked } : item
                              )
                            )
                          }
                          className="rounded border-border accent-primary"
                        />
                        <span>{p.title}</span>
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        {p.libraryMatch && (
                          <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 text-[10px] font-semibold">
                            Library Match ($0.00): {p.libraryMatch.title}
                          </span>
                        )}
                        <select
                          value={p.diagramType}
                          onChange={(e) =>
                            setDryRunProposals((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, diagramType: e.target.value as HybridDiagramType }
                                  : item
                              )
                            )
                          }
                          className="px-2 py-1 text-[11px] bg-muted border border-border rounded"
                        >
                          <option value="flowchart">Flowchart / Map (SVG)</option>
                          <option value="graph">Graph / Axis (SVG)</option>
                          <option value="number_line">Number Line (SVG)</option>
                          <option value="technical_diagram">Technical Apparatus (SVG)</option>
                          <option value="scientific_illustration">Scientific Illustration (AI Raster / SVG)</option>
                        </select>
                      </div>
                    </div>
                    <input
                      type="text"
                      value={p.imagePrompt}
                      onChange={(e) =>
                        setDryRunProposals((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, imagePrompt: e.target.value } : item
                          )
                        )
                      }
                      className="w-full px-2.5 py-1.5 text-xs bg-muted/40 border border-border rounded-lg text-foreground"
                      placeholder="Diagram description / prompt"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Sections In-Place Editor */}
          {loadingMaster ? (
            <div className="py-12 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              Building structured master_doc.json view...
            </div>
          ) : !masterDoc || masterDoc.sections.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground border border-border rounded-xl">
              No leaf sections detected yet in this document.
            </div>
          ) : (
            <div className="space-y-4">
              {masterDoc.sections.map((sec) => {
                const isThisSectionBusy = Boolean(busyAction?.startsWith(`${sec.id}:`));
                const wordCount = sec.bodyHtml
                  .replace(/<[^>]+>/g, " ")
                  .trim()
                  .split(/\s+/)
                  .filter(Boolean).length;

                return (
                  <div
                    key={sec.id}
                    className="border border-border rounded-xl bg-background p-4 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                          <span className="font-mono font-bold text-primary">{sec.code}</span>
                          {sec.isParentOverview && (
                            <span className="px-2 py-0.5 rounded bg-muted border border-border text-[10px]">
                              Parent Intro Only
                            </span>
                          )}
                          <span className="tabular-nums">{wordCount} words</span>
                          <span>·</span>
                          <span className="tabular-nums">{sec.worked_examples.length} examples</span>
                          <span>·</span>
                          <span className="tabular-nums">{sec.diagrams.length} diagrams</span>
                          <span>·</span>
                          <span className="tabular-nums">{sec.exercises.length} exercises</span>
                        </div>
                        <h3 className="text-sm font-bold text-foreground mt-0.5 truncate">
                          {sec.heading}
                        </h3>
                      </div>
                    </div>

                    {/* Optional targeted instruction */}
                    <input
                      type="text"
                      value={customNotesBySection[sec.id] || ""}
                      onChange={(e) =>
                        setCustomNotesBySection((prev) => ({
                          ...prev,
                          [sec.id]: e.target.value,
                        }))
                      }
                      placeholder="Optional targeted note for this section (e.g. 'Focus Kenyan example on Lake Victoria fishing' or 'Add titration table')..."
                      className="w-full px-3 py-1.5 text-xs bg-muted/30 border border-border rounded-lg text-foreground"
                    />

                    {/* Section, Diagram, & Exercise Toolbars */}
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <button
                        type="button"
                        onClick={() => handleInPlaceSectionAction(sec.id, "rewrite_simplify")}
                        disabled={Boolean(busyAction)}
                        className="px-2.5 py-1.5 rounded-lg border border-border bg-muted/50 hover:bg-muted text-foreground font-medium disabled:opacity-50"
                      >
                        Rewrite / Simplify
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInPlaceSectionAction(sec.id, "add_kenyan_example")}
                        disabled={Boolean(busyAction)}
                        className="px-2.5 py-1.5 rounded-lg border border-border bg-muted/50 hover:bg-muted text-foreground font-medium disabled:opacity-50"
                      >
                        + Add Kenyan Example
                      </button>
                      <button
                        type="button"
                        onClick={() => handleInPlaceSectionAction(sec.id, "fix_expand")}
                        disabled={Boolean(busyAction)}
                        className="px-2.5 py-1.5 rounded-lg border border-primary/25 bg-primary/10 hover:bg-primary/20 text-primary font-semibold disabled:opacity-50"
                      >
                        Fix / Expand Section Only
                      </button>

                      <span className="text-border px-1">|</span>

                      <button
                        type="button"
                        onClick={() =>
                          setDiagramFormState({
                            sectionId: sec.id,
                            mode: "add",
                            title: `${sec.heading} Visual`,
                            diagramType: "flowchart",
                            imagePrompt: `Clear Kenyan CBC textbook diagram illustrating ${sec.heading}`,
                            stepsText: "",
                            keyPoint: "",
                          })
                        }
                        disabled={Boolean(busyAction)}
                        className="px-2.5 py-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 font-medium flex items-center gap-1 disabled:opacity-50"
                      >
                        <Plus className="w-3 h-3" /> Add New Diagram
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setActiveLibrarySectionId(
                            activeLibrarySectionId === sec.id ? null : sec.id
                          )
                        }
                        disabled={Boolean(busyAction)}
                        className="px-2.5 py-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-medium flex items-center gap-1 disabled:opacity-50"
                      >
                        <Library className="w-3 h-3" /> Reuse from Library ($0)
                      </button>

                      <span className="text-border px-1">|</span>

                      <button
                        type="button"
                        onClick={() => handleInPlaceSectionAction(sec.id, "regenerate_qa")}
                        disabled={Boolean(busyAction)}
                        className="px-2.5 py-1.5 rounded-lg border border-border bg-muted/50 hover:bg-muted text-foreground font-medium disabled:opacity-50"
                      >
                        Regenerate Q&amp;A
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDifficultySectionId(difficultySectionId === sec.id ? null : sec.id)
                        }
                        disabled={Boolean(busyAction)}
                        className="px-2.5 py-1.5 rounded-lg border border-border bg-muted/50 hover:bg-muted text-foreground font-medium disabled:opacity-50"
                      >
                        Change Difficulty Mix
                      </button>

                      {isThisSectionBusy && (
                        <span className="inline-flex items-center gap-1 text-primary font-semibold ml-1">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Editing section only...
                        </span>
                      )}
                    </div>

                    {/* Inline Difficulty Mix Selector */}
                    {difficultySectionId === sec.id && (
                      <div className="p-3 rounded-lg bg-muted/30 border border-border flex flex-wrap items-center gap-2 text-xs">
                        <label className="font-semibold text-foreground">Target Mix:</label>
                        <input
                          type="text"
                          value={difficultyMixInput}
                          onChange={(e) => setDifficultyMixInput(e.target.value)}
                          className="flex-1 min-w-[200px] px-2.5 py-1 bg-background border border-border rounded"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleInPlaceSectionAction(sec.id, "change_difficulty_mix", {
                              difficultyMix: difficultyMixInput,
                            })
                          }
                          disabled={Boolean(busyAction)}
                          className="px-3 py-1 bg-primary text-primary-foreground rounded font-semibold"
                        >
                          Apply Mix
                        </button>
                      </div>
                    )}

                    {/* Library Picker Drawer */}
                    {activeLibrarySectionId === sec.id && (
                      <div className="p-3 rounded-lg bg-emerald-500/5 border border-emerald-500/25 space-y-2 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-foreground">
                            Diagram Library ({libraryEntries.length} reusable visuals available — $0.00 cost)
                          </span>
                          <button
                            type="button"
                            onClick={() => setActiveLibrarySectionId(null)}
                            className="text-muted-foreground hover:text-foreground"
                          >
                            Close
                          </button>
                        </div>
                        {libraryEntries.length === 0 ? (
                          <p className="text-muted-foreground">
                            No saved visuals in the Diagram Library yet. Generated diagrams are saved automatically here for future reuse.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto">
                            {libraryEntries.map((entry) => (
                              <div
                                key={entry.id}
                                className="p-2 rounded-lg bg-background border border-border flex items-center gap-2.5"
                              >
                                <img
                                  src={entry.pngUrl}
                                  alt={entry.altText}
                                  className="w-14 h-11 object-contain rounded border border-border bg-white shrink-0"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="font-semibold text-foreground truncate">
                                    {entry.title}
                                  </div>
                                  <div className="text-[10px] text-muted-foreground truncate">
                                    {entry.diagramType} · Used {entry.usageCount}×
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleInPlaceSectionAction(sec.id, "reuse_diagram", {
                                      diagramPayload: { libraryEntryId: entry.id },
                                    })
                                  }
                                  disabled={Boolean(busyAction)}
                                  className="px-2 py-1 text-[11px] font-semibold bg-emerald-600 text-white rounded shrink-0"
                                >
                                  Insert
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Section Existing Diagrams list with Edit Prompt / Regenerate */}
                    {sec.diagrams.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        {sec.diagrams.map((d) => (
                          <div
                            key={d.id}
                            className="p-2.5 rounded-lg border border-border bg-muted/20 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {d.pngUrl && (
                                <img
                                  src={d.pngUrl}
                                  alt={d.altText}
                                  className="w-12 h-10 object-contain rounded border border-border bg-white shrink-0"
                                />
                              )}
                              <div className="min-w-0">
                                <div className="font-semibold text-foreground truncate">
                                  {d.title}
                                </div>
                                <div className="text-[10px] text-muted-foreground truncate">
                                  {d.diagramType} {d.reusedFromLibrary ? "· Library" : ""}
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setDiagramFormState({
                                  sectionId: sec.id,
                                  mode: "edit",
                                  diagramId: d.id,
                                  title: d.title,
                                  diagramType: d.diagramType,
                                  imagePrompt: d.imagePrompt || d.caption,
                                  stepsText: (d.steps || []).join("\n"),
                                  keyPoint: d.keyPoint || "",
                                })
                              }
                              className="px-2.5 py-1 text-[11px] font-medium bg-background hover:bg-muted border border-border rounded shrink-0"
                            >
                              Edit Prompt / Regen
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Inline Add/Edit Diagram Form */}
                    {diagramFormState && diagramFormState.sectionId === sec.id && (
                      <div className="p-3.5 rounded-xl border border-primary/30 bg-primary/5 space-y-2.5 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-foreground">
                            {diagramFormState.mode === "edit"
                              ? "Edit Diagram Prompt & Regenerate"
                              : "Add New Hybrid Diagram"}
                          </span>
                          <button
                            type="button"
                            onClick={() => setDiagramFormState(null)}
                            className="text-muted-foreground hover:text-foreground"
                          >
                            Cancel
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={diagramFormState.title}
                            onChange={(e) =>
                              setDiagramFormState((prev) =>
                                prev ? { ...prev, title: e.target.value } : prev
                              )
                            }
                            placeholder="Figure Title"
                            className="px-2.5 py-1.5 bg-background border border-border rounded"
                          />
                          <select
                            value={diagramFormState.diagramType}
                            onChange={(e) =>
                              setDiagramFormState((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      diagramType: e.target.value as HybridDiagramType,
                                    }
                                  : prev
                              )
                            }
                            className="px-2.5 py-1.5 bg-background border border-border rounded"
                          >
                            <option value="flowchart">Flowchart / Hub ($0 SVG)</option>
                            <option value="graph">Graph / Axis Plot ($0 SVG)</option>
                            <option value="number_line">Number Line ($0 SVG)</option>
                            <option value="technical_diagram">Apparatus / Circuit ($0 SVG)</option>
                            <option value="scientific_illustration">
                              Scientific Illustration (Gemini Image API + 6–10 labels)
                            </option>
                          </select>
                        </div>
                        <textarea
                          rows={2}
                          value={diagramFormState.imagePrompt}
                          onChange={(e) =>
                            setDiagramFormState((prev) =>
                              prev ? { ...prev, imagePrompt: e.target.value } : prev
                            )
                          }
                          placeholder="Visual description / scientific illustration prompt..."
                          className="w-full px-2.5 py-1.5 bg-background border border-border rounded"
                        />
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <textarea
                            rows={2}
                            value={diagramFormState.stepsText}
                            onChange={(e) =>
                              setDiagramFormState((prev) =>
                                prev ? { ...prev, stepsText: e.target.value } : prev
                              )
                            }
                            placeholder="Optional numbered steps (one per line, rendered as real editable text below diagram)"
                            className="px-2.5 py-1.5 bg-background border border-border rounded"
                          />
                          <textarea
                            rows={2}
                            value={diagramFormState.keyPoint}
                            onChange={(e) =>
                              setDiagramFormState((prev) =>
                                prev ? { ...prev, keyPoint: e.target.value } : prev
                              )
                            }
                            placeholder="Optional Key Point callout (rendered as yellow box below steps)"
                            className="px-2.5 py-1.5 bg-background border border-border rounded"
                          />
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() =>
                              handleInPlaceSectionAction(
                                sec.id,
                                diagramFormState.mode === "edit" ? "edit_diagram" : "add_diagram",
                                {
                                  diagramPayload: {
                                    diagramId: diagramFormState.diagramId,
                                    title: diagramFormState.title,
                                    diagramType: diagramFormState.diagramType,
                                    imagePrompt: diagramFormState.imagePrompt,
                                    steps: diagramFormState.stepsText
                                      .split("\n")
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                    keyPoint: diagramFormState.keyPoint.trim(),
                                  },
                                }
                              )
                            }
                            disabled={Boolean(busyAction)}
                            className="px-4 py-1.5 bg-primary text-primary-foreground rounded-lg font-semibold flex items-center gap-1.5"
                          >
                            <Layers className="w-3.5 h-3.5" />
                            {diagramFormState.mode === "edit" ? "Regenerate Diagram" : "Generate & Insert"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Zero-Token Print Preview Modal Overlay */}
      {printHtmlPreview && (
        <div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-4xl w-full h-[88vh] flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-border flex items-center justify-between">
              <span className="text-sm font-bold text-foreground">
                Print-Ready Study Guide (Save as PDF via Browser Print)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => printIframeRef.current?.contentWindow?.print()}
                  className="px-3 py-1.5 text-xs font-semibold bg-primary text-primary-foreground rounded-lg flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print / Save as PDF
                </button>
                <button
                  type="button"
                  onClick={() =>
                    triggerBlobDownload(
                      new Blob([printHtmlPreview], { type: "text/html" }),
                      `${unit.slug || "study-guide"}-printable.html`
                    )
                  }
                  className="px-3 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover text-foreground rounded-lg border border-border"
                >
                  Download .HTML
                </button>
                <button
                  type="button"
                  onClick={() => setPrintHtmlPreview(null)}
                  className="p-1.5 hover:bg-muted rounded-lg text-muted-foreground"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <iframe
              ref={printIframeRef}
              title="Printable Study Guide"
              srcDoc={printHtmlPreview}
              className="w-full flex-1 bg-white"
            />
          </div>
        </div>
      )}
    </div>
  );
}
