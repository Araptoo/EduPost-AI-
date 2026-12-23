import React, { useEffect, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  GraduationCap,
  HelpCircle,
  Loader2,
  RefreshCw,
  Sparkles,
  Table as TableIcon,
  X,
} from "lucide-react";
import {
  BatchQueueRecord,
  ExamPaperFormat,
  ExamType,
  MasterDocJson,
  NotesGenerationJob,
  NotesGenerationUnitResult,
} from "../types";
import {
  ensureUnitMasterDocApi,
  exportSecondaryResourceApi,
  generateSecondaryResourceApi,
  listBatchQueueApi,
  refreshBatchStatusApi,
} from "../lib/notesSync";

interface SecondaryResourcesDrawerProps {
  job: NotesGenerationJob;
  unit: NotesGenerationUnitResult;
  userId: string;
  isSuperAdmin: boolean;
  onJobUpdated: (job: NotesGenerationJob, updatedUnit: NotesGenerationUnitResult) => void;
  onClose: () => void;
}

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export default function SecondaryResourcesDrawer({
  job,
  unit,
  userId,
  isSuperAdmin,
  onJobUpdated,
  onClose,
}: SecondaryResourcesDrawerProps) {
  const [activeTab, setActiveTab] = useState<
    "question_bank" | "exam_pack" | "lesson_plans" | "records_of_work"
  >("question_bank");
  const [masterDoc, setMasterDoc] = useState<MasterDocJson | undefined>(unit.masterDoc);
  const [selectedCodes, setSelectedCodes] = useState<string[]>([]);
  const [queueAsBatch, setQueueAsBatch] = useState(false);
  const [batches, setBatches] = useState<BatchQueueRecord[]>([]);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [noticeMsg, setNoticeMsg] = useState("");

  // Question Bank controls
  const [questionCount, setQuestionCount] = useState(20);
  const [difficultyFocus, setDifficultyFocus] = useState("Balanced (Easy / Moderate / Challenging)");

  // Exam controls
  const [examType, setExamType] = useState<ExamType>("Mid-Term");
  const [totalMarks, setTotalMarks] = useState(50);
  const [duration, setDuration] = useState("1 hr 30 mins");
  const [term, setTerm] = useState("Term 1");
  const [paperFormat, setPaperFormat] = useState<ExamPaperFormat>(
    "Section A Structured + Section B Long"
  );

  // Lesson Plan / Records controls
  const [startingWeek, setStartingWeek] = useState(1);
  const [lessonsPerWeek, setLessonsPerWeek] = useState(3);

  useEffect(() => {
    let mounted = true;
    const init = async () => {
      if (!unit.masterDoc) {
        try {
          const ensured = await ensureUnitMasterDocApi({
            jobId: job.id,
            unitId: unit.unitId,
            userId,
            isSuperAdmin,
          });
          if (mounted) {
            setMasterDoc(ensured.masterDoc);
            onJobUpdated(ensured.job, ensured.unit);
          }
        } catch {
          // handled cleanly
        }
      } else {
        setMasterDoc(unit.masterDoc);
      }
      const b = await listBatchQueueApi(userId, isSuperAdmin).catch(() => []);
      if (mounted) setBatches(b);
    };
    init();
    return () => {
      mounted = false;
    };
  }, [job.id, unit.unitId]);

  const bundle = unit.secondaryResources || {};

  const handleGenerate = async (
    kind: "question_bank" | "exam_pack" | "lesson_plans" | "records_of_work"
  ) => {
    setBusyMsg(`Generating ${kind.replace(/_/g, " ")}...`);
    setErrorMsg("");
    setNoticeMsg("");
    try {
      const res = await generateSecondaryResourceApi({
        jobId: job.id,
        unitId: unit.unitId,
        userId,
        isSuperAdmin,
        kind,
        selectedSectionCodes: selectedCodes.length > 0 ? selectedCodes : undefined,
        questionCount,
        difficultyFocus,
        examType,
        totalMarks,
        duration,
        paperFormat,
        term,
        startingWeek,
        lessonsPerWeek,
        queueAsBatch: kind === "records_of_work" ? false : queueAsBatch,
      });
      onJobUpdated(res.job, res.unit);
      if (res.queuedBatch) {
        setBatches((prev) => [res.queuedBatch!, ...prev]);
        setNoticeMsg(
          `Queued overnight Batch API job (${res.queuedBatch.label}) at 50% discount ($${res.queuedBatch.estimatedCostUsd}).`
        );
      } else if (kind === "records_of_work") {
        setNoticeMsg("Built Records of Work Covered instantly ($0.00 LLM tokens).");
      } else {
        setNoticeMsg(
          `Generated ${kind.replace(/_/g, " ")} cleanly${
            res.cachedTokensSaved ? ` (~${res.cachedTokensSaved.toLocaleString()} cached prefix tokens reused)` : ""
          }.`
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Secondary generation failed.");
    } finally {
      setBusyMsg(null);
    }
  };

  const handleExport = async (
    exportKind:
      | "student_exam_docx"
      | "teacher_marking_docx"
      | "qa_questions_docx"
      | "qa_answers_docx"
      | "lesson_plans_docx"
      | "records_work_docx"
      | "records_work_csv"
      | "records_work_xlsx",
    examId?: string
  ) => {
    setBusyMsg(`Exporting ${exportKind}...`);
    setErrorMsg("");
    try {
      const { blob, fileName } = await exportSecondaryResourceApi({
        jobId: job.id,
        unitId: unit.unitId,
        userId,
        isSuperAdmin,
        exportKind,
        examId,
      });
      triggerDownload(blob, fileName);
      setNoticeMsg(`Downloaded ${fileName} ($0.00 LLM tokens).`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Export failed.");
    } finally {
      setBusyMsg(null);
    }
  };

  const handleRefreshBatch = async (batchId: string) => {
    const updated = await refreshBatchStatusApi(batchId);
    if (updated) {
      setBatches((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    }
  };

  const leafSections = (masterDoc?.sections || []).filter((s) => !s.isParentOverview);

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
      <div className="bg-card border border-border rounded-2xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border flex flex-wrap items-center justify-between gap-3 bg-muted/20">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-primary flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              Generate Related Curriculum Resources (Single Master JSON → Spin Off Everything)
            </div>
            <h2 className="text-base sm:text-lg font-bold text-foreground truncate">
              {unit.subStrandCode} {unit.title}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none px-2.5 py-1.5 rounded-lg border border-border bg-background">
              <input
                type="checkbox"
                checked={queueAsBatch}
                onChange={(e) => setQueueAsBatch(e.target.checked)}
                className="rounded border-border accent-primary"
              />
              <span>Queue as Overnight Batch Job (50% cheaper)</span>
            </label>
            <button
              type="button"
              onClick={onClose}
              className="p-2 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 pt-3 border-b border-border flex flex-wrap gap-2 bg-background">
          {[
            { id: "question_bank" as const, label: "Topical Q&A Bank", icon: HelpCircle },
            { id: "exam_pack" as const, label: "Exams & Marking Schemes", icon: ClipboardCheck },
            { id: "lesson_plans" as const, label: "KICD CBC Lesson Plans", icon: GraduationCap },
            { id: "records_of_work" as const, label: "Records of Work ($0)", icon: TableIcon },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
                  activeTab === t.id
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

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

          {/* Optional Sub-strand Scope Filter */}
          {leafSections.length > 0 && (
            <div className="p-3 rounded-xl bg-muted/25 border border-border space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-foreground">
                  Sub-Strand Scope ({selectedCodes.length === 0 ? "All sections" : `${selectedCodes.length} selected`})
                </span>
                {selectedCodes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedCodes([])}
                    className="text-[11px] text-primary hover:underline"
                  >
                    Reset to All
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {leafSections.map((sec) => {
                  const active = selectedCodes.includes(sec.code);
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      onClick={() =>
                        setSelectedCodes((prev) =>
                          prev.includes(sec.code)
                            ? prev.filter((c) => c !== sec.code)
                            : [...prev, sec.code]
                        )
                      }
                      className={`px-2 py-1 rounded-md text-[11px] border ${
                        active
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background text-muted-foreground border-border hover:text-foreground"
                      }`}
                    >
                      {sec.heading}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 1: TOPICAL Q&A BANK */}
          {activeTab === "question_bank" && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl border border-border bg-muted/20 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Question Count
                  </label>
                  <select
                    value={questionCount}
                    onChange={(e) => setQuestionCount(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg"
                  >
                    <option value={10}>10 Questions</option>
                    <option value={15}>15 Questions</option>
                    <option value={20}>20 Questions</option>
                    <option value={30}>30 Questions</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Difficulty &amp; Cognitive Focus
                  </label>
                  <select
                    value={difficultyFocus}
                    onChange={(e) => setDifficultyFocus(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg"
                  >
                    <option value="Balanced (Easy / Moderate / Challenging)">
                      Balanced (Easy / Moderate / Challenging)
                    </option>
                    <option value="KNEC Application & Analysis Focus">
                      KNEC Application &amp; Analysis Focus
                    </option>
                    <option value="Revision Recall & Foundation">
                      Revision Recall &amp; Foundation
                    </option>
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => handleGenerate("question_bank")}
                  disabled={Boolean(busyMsg)}
                  className="px-4 py-2 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-xl flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {busyMsg ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  {queueAsBatch ? "Queue Q&A Batch (50% Off)" : "Generate Topical Q&A Bank"}
                </button>
              </div>

              {bundle.questionBank && bundle.questionBank.length > 0 && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-foreground">
                      {bundle.questionBank.length} Questions Generated
                    </span>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleExport("qa_questions_docx")}
                        disabled={Boolean(busyMsg)}
                        className="px-3 py-1.5 text-xs font-medium bg-muted hover:bg-muted-hover rounded-lg border border-border flex items-center gap-1.5"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        Questions-Only .DOCX
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExport("qa_answers_docx")}
                        disabled={Boolean(busyMsg)}
                        className="px-3 py-1.5 text-xs font-semibold bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 rounded-lg border border-emerald-500/30 flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        With Marking Scheme .DOCX
                      </button>
                    </div>
                  </div>
                  <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                    {bundle.questionBank.map((q, idx) => (
                      <div key={q.id} className="p-3 rounded-xl border border-border bg-background text-xs space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                          <span className="font-bold text-primary">Q{idx + 1}</span>
                          <span>·</span>
                          <span>{q.sub_strand}</span>
                          <span>·</span>
                          <span>{q.difficulty}</span>
                          <span>·</span>
                          <span>{q.cognitive_level}</span>
                          <span>·</span>
                          <span className="font-semibold text-foreground">{q.marks} mks</span>
                        </div>
                        <p className="font-medium text-foreground">{q.question_text}</p>
                        <div className="pl-3 border-l-2 border-emerald-500/40 text-[11px] text-muted-foreground space-y-0.5">
                          {q.marking_points.map((mp, mIdx) => (
                            <div key={mIdx}>✓ {mp}</div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: EXAM PACKS & SEPARATE MARKING SCHEMES */}
          {activeTab === "exam_pack" && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl border border-border bg-muted/20 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Exam Type
                  </label>
                  <select
                    value={examType}
                    onChange={(e) => setExamType(e.target.value as ExamType)}
                    className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg"
                  >
                    {[
                      "Opener",
                      "Mid-Term",
                      "End-Term 1",
                      "End-Term 2",
                      "End-Term 3",
                      "End-Year",
                      "Topical Exam / CAT",
                      "Random Quiz",
                      "Full Question Data Bank + Answers",
                    ].map((et) => (
                      <option key={et} value={et}>
                        {et}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Total Marks
                  </label>
                  <select
                    value={totalMarks}
                    onChange={(e) => setTotalMarks(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg"
                  >
                    <option value={20}>20 Marks</option>
                    <option value={30}>30 Marks</option>
                    <option value={50}>50 Marks</option>
                    <option value={80}>80 Marks</option>
                    <option value={100}>100 Marks</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Duration
                  </label>
                  <input
                    type="text"
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Term
                  </label>
                  <select
                    value={term}
                    onChange={(e) => setTerm(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg"
                  >
                    <option value="Term 1">Term 1</option>
                    <option value="Term 2">Term 2</option>
                    <option value="Term 3">Term 3</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Paper Format
                  </label>
                  <select
                    value={paperFormat}
                    onChange={(e) => setPaperFormat(e.target.value as ExamPaperFormat)}
                    className="w-full px-3 py-2 text-xs bg-background border border-border rounded-lg"
                  >
                    <option value="Section A Structured + Section B Long">
                      Section A Structured + Section B Long
                    </option>
                    <option value="MCQ + Structured">MCQ + Structured</option>
                    <option value="Practical / CBC Project">Practical / CBC Project</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => handleGenerate("exam_pack")}
                    disabled={Boolean(busyMsg)}
                    className="w-full px-4 py-2 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-xl flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    {busyMsg ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ClipboardCheck className="w-3.5 h-3.5" />}
                    {queueAsBatch ? "Queue Exam Batch (50% Off)" : "Generate Exam & Marking Scheme"}
                  </button>
                </div>
              </div>

              {bundle.exams && bundle.exams.length > 0 && (
                <div className="space-y-3">
                  {bundle.exams.map((ex) => (
                    <div
                      key={ex.id}
                      className="p-4 rounded-xl border border-border bg-background space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-bold text-foreground">{ex.title}</h4>
                          <p className="text-xs text-muted-foreground">
                            {ex.examType} · {ex.totalMarks} Marks · {ex.duration} · {ex.paperFormat}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => handleExport("student_exam_docx", ex.id)}
                            disabled={Boolean(busyMsg)}
                            className="px-3 py-1.5 text-xs font-semibold bg-primary/10 hover:bg-primary/20 text-primary border border-primary/25 rounded-lg flex items-center gap-1.5"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Student_Exam_Paper.docx
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExport("teacher_marking_docx", ex.id)}
                            disabled={Boolean(busyMsg)}
                            className="px-3 py-1.5 text-xs font-semibold bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-300 border border-red-500/25 rounded-lg flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Teacher_Marking_Scheme.docx
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: KICD CBC LESSON PLANS */}
          {activeTab === "lesson_plans" && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl border border-border bg-muted/20 flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Starting Week
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={14}
                    value={startingWeek}
                    onChange={(e) => setStartingWeek(Math.max(1, Number(e.target.value) || 1))}
                    className="w-28 px-3 py-2 text-xs bg-background border border-border rounded-lg tabular-nums"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleGenerate("lesson_plans")}
                  disabled={Boolean(busyMsg)}
                  className="px-4 py-2 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground rounded-xl flex items-center gap-1.5 disabled:opacity-50"
                >
                  {busyMsg ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GraduationCap className="w-3.5 h-3.5" />}
                  Generate KICD CBC Lesson Plans
                </button>
                {bundle.lessonPlans && bundle.lessonPlans.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleExport("lesson_plans_docx")}
                    disabled={Boolean(busyMsg)}
                    className="px-4 py-2 text-xs font-semibold bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 rounded-xl flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Lesson Plans (.DOCX)
                  </button>
                )}
              </div>

              {bundle.lessonPlans && bundle.lessonPlans.length > 0 && (
                <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
                  {bundle.lessonPlans.map((lp) => (
                    <div key={lp.id} className="p-3.5 rounded-xl border border-border bg-background text-xs space-y-1.5">
                      <div className="font-bold text-primary">
                        Week {lp.week}, Lesson {lp.lesson} — {lp.sub_strand}
                      </div>
                      <p>
                        <strong>Inquiry Question:</strong> {lp.key_inquiry_question}
                      </p>
                      <p className="text-muted-foreground">
                        <strong>Outcomes:</strong> {lp.specific_learning_outcomes.join("; ")}
                      </p>
                      <p className="text-muted-foreground">
                        <strong>Competencies &amp; Values:</strong> {lp.core_competencies.join(", ")} · {lp.values.join(", ")}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: RECORDS OF WORK COVERED ($0.00) */}
          {activeTab === "records_of_work" && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl border border-border bg-muted/20 flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Starting Week
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={14}
                    value={startingWeek}
                    onChange={(e) => setStartingWeek(Math.max(1, Number(e.target.value) || 1))}
                    className="w-24 px-3 py-2 text-xs bg-background border border-border rounded-lg tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                    Lessons / Week
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={lessonsPerWeek}
                    onChange={(e) => setLessonsPerWeek(Math.max(1, Number(e.target.value) || 3))}
                    className="w-24 px-3 py-2 text-xs bg-background border border-border rounded-lg tabular-nums"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleGenerate("records_of_work")}
                  disabled={Boolean(busyMsg)}
                  className="px-4 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl flex items-center gap-1.5 disabled:opacity-50"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  Build Records of Work ($0.00 Instant)
                </button>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleExport("records_work_docx")}
                    disabled={Boolean(busyMsg)}
                    className="px-3 py-2 text-xs font-medium bg-background hover:bg-muted border border-border rounded-lg"
                  >
                    .DOCX
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport("records_work_csv")}
                    disabled={Boolean(busyMsg)}
                    className="px-3 py-2 text-xs font-medium bg-background hover:bg-muted border border-border rounded-lg"
                  >
                    .CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport("records_work_xlsx")}
                    disabled={Boolean(busyMsg)}
                    className="px-3 py-2 text-xs font-medium bg-background hover:bg-muted border border-border rounded-lg flex items-center gap-1"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                    .XLSX
                  </button>
                </div>
              </div>

              {bundle.recordsOfWork && bundle.recordsOfWork.length > 0 && (
                <div className="border border-border rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-muted text-muted-foreground">
                      <tr>
                        <th className="p-2.5">Week</th>
                        <th className="p-2.5">Lesson</th>
                        <th className="p-2.5">Sub-Strand</th>
                        <th className="p-2.5">Work Covered</th>
                        <th className="p-2.5">Resources</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border bg-background">
                      {bundle.recordsOfWork.map((r) => (
                        <tr key={r.id}>
                          <td className="p-2.5 font-semibold">{r.week}</td>
                          <td className="p-2.5">{r.lessonRange}</td>
                          <td className="p-2.5 font-medium">{r.subStrand}</td>
                          <td className="p-2.5 text-muted-foreground">{r.workCovered}</td>
                          <td className="p-2.5 text-muted-foreground">{r.teachingLearningResources}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Queued Batch API Jobs Status */}
          {batches.length > 0 && (
            <div className="p-4 rounded-xl border border-border bg-muted/20 space-y-2.5">
              <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-primary" />
                Overnight Batch API Queue (50% Cost Discount)
              </div>
              <div className="space-y-2">
                {batches.slice(0, 6).map((b) => (
                  <div
                    key={b.id}
                    className="p-2.5 rounded-lg bg-background border border-border flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-foreground">{b.label}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {b.model} · Status: <strong>{b.status}</strong> · Est. 50% off: ${b.estimatedCostUsd}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRefreshBatch(b.id)}
                      className="px-2.5 py-1 text-[11px] bg-muted hover:bg-muted-hover rounded border border-border flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Refresh
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
