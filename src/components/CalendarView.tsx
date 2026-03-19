import { useState } from "react";
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameMonth, isSameDay, addMonths, subMonths, startOfWeek, endOfWeek } from "date-fns";
import { ChevronLeft, ChevronRight, Clock, CheckCircle, Calendar as CalendarIcon, X, ArrowRight, FileText } from "lucide-react";
import { ArticleDraft } from "../types";

export default function CalendarView({
  drafts,
  onEdit,
}: {
  drafts: ArticleDraft[];
  onEdit: (d: ArticleDraft) => void;
}) {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [viewMode, setViewMode] = useState<"calendar" | "list">("calendar");

  const monthStart = startOfMonth(currentDate);
  const monthEnd = endOfMonth(monthStart);
  const startDate = startOfWeek(monthStart);
  const endDate = endOfWeek(monthEnd);
  
  const calendarDays = eachDayOfInterval({ start: startDate, end: endDate });

  const nextMonth = () => setCurrentDate(addMonths(currentDate, 1));
  const prevMonth = () => setCurrentDate(subMonths(currentDate, 1));

  const getDayDrafts = (day: Date) => {
    return drafts.filter((d) => isSameDay(new Date(d.scheduledAt || d.createdAt), day));
  };

  const selectedDateDrafts = selectedDate ? getDayDrafts(selectedDate) : [];

  return (
    <div className="max-w-6xl mx-auto py-8 px-4 sm:px-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between mb-8 gap-4">
        <div>
          <h2 className="text-3xl font-bold text-slate-900 tracking-tight flex items-center gap-3">
            <CalendarIcon className="w-8 h-8 text-emerald-500" />
            Content Calendar
          </h2>
          <p className="text-slate-500 mt-1">Plan and schedule your education content</p>
        </div>
        
        <div className="flex items-center gap-2 bg-white p-1 rounded-xl border border-slate-200 shadow-sm">
          <button 
            onClick={() => setViewMode("calendar")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${viewMode === "calendar" ? "bg-emerald-500 text-white shadow-md" : "text-slate-500 hover:bg-slate-50"}`}
          >
            Grid
          </button>
          <button 
            onClick={() => setViewMode("list")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${viewMode === "list" ? "bg-emerald-500 text-white shadow-md" : "text-slate-500 hover:bg-slate-50"}`}
          >
            List
          </button>
        </div>
        
        <div className="flex items-center gap-4 bg-white p-1.5 rounded-2xl border border-slate-200 shadow-sm self-stretch sm:self-auto">
          <button 
            onClick={prevMonth} 
            className="p-2 hover:bg-slate-50 rounded-xl transition-colors text-slate-600"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <span className="font-bold text-slate-900 min-w-[140px] text-center">
            {format(currentDate, "MMMM yyyy")}
          </span>
          <button 
            onClick={nextMonth} 
            className="p-2 hover:bg-slate-50 rounded-xl transition-colors text-slate-600"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
      </div>

      {viewMode === "calendar" ? (
        <div className="bg-white rounded-3xl shadow-xl shadow-slate-200/50 border border-slate-200 overflow-hidden">
          <div className="grid grid-cols-7 border-b border-slate-100">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
              <div key={day} className="py-4 text-center text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                {day}
              </div>
            ))}
          </div>
          
          <div className="grid grid-cols-7 gap-px bg-slate-100">
            {calendarDays.map((day) => {
              const dayDrafts = getDayDrafts(day);
              const isCurrentMonth = isSameMonth(day, monthStart);
              const isToday = isSameDay(day, new Date());
              
              return (
                <div 
                  key={day.toString()} 
                  onClick={() => setSelectedDate(day)}
                  className={`bg-white min-h-[80px] sm:min-h-[140px] p-2 transition-all cursor-pointer hover:bg-slate-50/50 relative group ${!isCurrentMonth ? "bg-slate-50/50 opacity-40" : ""}`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className={`text-xs font-bold w-7 h-7 flex items-center justify-center rounded-full transition-colors ${isToday ? "bg-emerald-500 text-white" : "text-slate-400 group-hover:text-slate-900"}`}>
                      {format(day, "d")}
                    </span>
                    {dayDrafts.length > 0 && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 sm:hidden" />
                    )}
                  </div>
                  
                  <div className="hidden sm:block space-y-1">
                    {dayDrafts.slice(0, 3).map((draft) => {
                      const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
                      return (
                        <div
                          key={draft.id}
                          className={`px-2 py-1 rounded-lg text-[9px] font-bold truncate border ${
                            draft.status === "published" 
                              ? "bg-emerald-50 text-emerald-700 border-emerald-100" 
                              : "bg-amber-50 text-amber-700 border-amber-100"
                          }`}
                        >
                          {activeVersion?.title || "Untitled"}
                        </div>
                      );
                    })}
                    {dayDrafts.length > 3 && (
                      <div className="text-[9px] font-bold text-slate-400 pl-2">
                        + {dayDrafts.length - 3} more
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {drafts.filter(d => d.status === "scheduled" || d.status === "published").sort((a, b) => (b.scheduledAt || b.createdAt) - (a.scheduledAt || a.createdAt)).map(draft => {
            const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
            const date = new Date(draft.scheduledAt || draft.createdAt);
            return (
              <div 
                key={draft.id}
                onClick={() => onEdit(draft)}
                className="bg-white p-6 rounded-3xl shadow-sm border border-slate-200 flex items-center gap-6 cursor-pointer hover:border-emerald-300 transition-all group"
              >
                <div className="w-16 h-16 bg-slate-50 rounded-2xl flex flex-col items-center justify-center shrink-0 border border-slate-100">
                  <span className="text-[10px] font-bold text-slate-400 uppercase">{format(date, "MMM")}</span>
                  <span className="text-xl font-bold text-slate-900">{format(date, "d")}</span>
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    {draft.status === "published" ? (
                      <span className="text-[9px] font-bold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded uppercase">Published</span>
                    ) : (
                      <span className="text-[9px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded uppercase">Scheduled</span>
                    )}
                    <span className="text-[9px] font-bold text-slate-400 uppercase">{format(date, "h:mm a")}</span>
                  </div>
                  <h4 className="font-bold text-slate-900 group-hover:text-emerald-600 transition-colors">{activeVersion?.title}</h4>
                </div>
                <ArrowRight className="w-5 h-5 text-slate-300 group-hover:text-emerald-500 transition-all" />
              </div>
            );
          })}
          {drafts.length === 0 && (
            <div className="text-center py-20 bg-white rounded-3xl border border-slate-200 border-dashed">
              <CalendarIcon className="w-12 h-12 text-slate-200 mx-auto mb-4" />
              <p className="text-slate-500 font-medium">No scheduled or published posts found.</p>
            </div>
          )}
        </div>
      )}

      {/* Detailed Day View Modal */}
      {selectedDate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-200">
            <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div>
                <h3 className="text-xl font-bold text-slate-900">
                  {format(selectedDate, "EEEE, MMMM do")}
                </h3>
                <p className="text-xs text-slate-500 font-medium">
                  {selectedDateDrafts.length} {selectedDateDrafts.length === 1 ? 'post' : 'posts'} scheduled
                </p>
              </div>
              <button 
                onClick={() => setSelectedDate(null)}
                className="p-2 hover:bg-white rounded-xl transition-all text-slate-400 hover:text-slate-900 shadow-sm border border-transparent hover:border-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-6 max-h-[60vh] overflow-auto space-y-4">
              {selectedDateDrafts.length === 0 ? (
                <div className="text-center py-12">
                  <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center mx-auto mb-4">
                    <CalendarIcon className="w-8 h-8 text-slate-200" />
                  </div>
                  <p className="text-slate-400 font-medium">No posts scheduled for this day.</p>
                </div>
              ) : (
                selectedDateDrafts.map((draft) => {
                  const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
                  return (
                    <div 
                      key={draft.id}
                      onClick={() => {
                        onEdit(draft);
                        setSelectedDate(null);
                      }}
                      className="group p-4 bg-white rounded-2xl border border-slate-100 hover:border-emerald-200 hover:shadow-md transition-all cursor-pointer flex items-center justify-between"
                    >
                      <div className="flex-1 pr-4">
                        <div className="flex items-center gap-2 mb-1.5">
                          {draft.status === "published" ? (
                            <span className="flex items-center gap-1 text-[9px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded uppercase tracking-wider">
                              <CheckCircle className="w-2.5 h-2.5" /> Published
                            </span>
                          ) : (
                            <span className="flex items-center gap-1 text-[9px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded uppercase tracking-wider">
                              <Clock className="w-2.5 h-2.5" /> Scheduled
                            </span>
                          )}
                          <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">
                            {format(new Date(draft.scheduledAt || draft.createdAt), "h:mm a")}
                          </span>
                        </div>
                        <h4 className="text-sm font-bold text-slate-900 group-hover:text-emerald-600 transition-colors line-clamp-2">
                          {activeVersion?.title || "Untitled"}
                        </h4>
                      </div>
                      <div className="w-8 h-8 rounded-full bg-slate-50 flex items-center justify-center text-slate-400 group-hover:bg-emerald-50 group-hover:text-emerald-600 transition-all">
                        <ArrowRight className="w-4 h-4" />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            
            <div className="p-6 bg-slate-50 border-t border-slate-100">
              <button 
                onClick={() => setSelectedDate(null)}
                className="w-full py-3 bg-white border border-slate-200 text-slate-600 rounded-xl text-sm font-bold hover:bg-slate-100 transition-all"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
