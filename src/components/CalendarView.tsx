import { useState } from "react";
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameMonth, isSameDay, addMonths, subMonths } from "date-fns";
import { ChevronLeft, ChevronRight, Clock, CheckCircle } from "lucide-react";
import { ArticleDraft } from "../types";

export default function CalendarView({
  drafts,
  onEdit,
}: {
  drafts: ArticleDraft[];
  onEdit: (d: ArticleDraft) => void;
}) {
  const [currentDate, setCurrentDate] = useState(new Date());

  const monthStart = startOfMonth(currentDate);
  const monthEnd = endOfMonth(monthStart);
  const days = eachDayOfInterval({ start: monthStart, end: monthEnd });

  const nextMonth = () => setCurrentDate(addMonths(currentDate, 1));
  const prevMonth = () => setCurrentDate(subMonths(currentDate, 1));

  return (
    <div className="max-w-6xl mx-auto py-8 px-6">
      <div className="flex items-center justify-between mb-8">
        <h2 className="text-3xl font-bold text-slate-900 tracking-tight">Content Calendar</h2>
        <div className="flex items-center gap-4 bg-white p-2 rounded-xl border border-slate-200 shadow-sm">
          <button onClick={prevMonth} className="p-2 hover:bg-slate-50 rounded-lg"><ChevronLeft className="w-5 h-5" /></button>
          <span className="font-bold text-lg w-40 text-center">{format(currentDate, "MMMM yyyy")}</span>
          <button onClick={nextMonth} className="p-2 hover:bg-slate-50 rounded-lg"><ChevronRight className="w-5 h-5" /></button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-px bg-slate-200 rounded-2xl overflow-hidden border border-slate-200 shadow-sm">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
          <div key={day} className="bg-slate-50 py-3 text-center text-xs font-bold text-slate-500 uppercase tracking-wider">
            {day}
          </div>
        ))}
        {days.map((day) => {
          const dayDrafts = drafts.filter((d) => isSameDay(new Date(d.scheduledAt || d.createdAt), day));
          return (
            <div key={day.toString()} className={`bg-white min-h-[120px] p-2 ${!isSameMonth(day, monthStart) ? "bg-slate-50" : ""}`}>
              <div className="text-xs font-bold text-slate-400 mb-2">{format(day, "d")}</div>
              <div className="space-y-1">
                {dayDrafts.map((draft) => {
                  const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
                  return (
                    <button
                      key={draft.id}
                      onClick={() => onEdit(draft)}
                      className={`w-full text-left p-2 rounded-lg text-[10px] font-bold truncate transition-all ${draft.status === "published" ? "bg-emerald-50 text-emerald-700 border border-emerald-100" : "bg-amber-50 text-amber-700 border border-amber-100"}`}
                    >
                      {activeVersion?.title || "Untitled"}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
