import { useState } from "react";
import { ChevronLeft, ChevronRight, Clock, CheckCircle, Calendar as CalendarIcon, X, ArrowRight, FileText } from "lucide-react";
import { ArticleDraft } from "../types";

const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
const endOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth() + 1, 0);
const startOfWeek = (d: Date) => {
  const res = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  res.setDate(res.getDate() - res.getDay());
  return res;
};
const endOfWeek = (d: Date) => {
  const res = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  res.setDate(res.getDate() + (6 - res.getDay()));
  return res;
};
const eachDayOfInterval = ({ start, end }: { start: Date; end: Date }) => {
  const days: Date[] = [];
  const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const limit = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  while (cur <= limit) {
    days.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return days;
};
const isSameMonth = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const addMonths = (d: Date, n: number) => {
  const targetMonth = d.getMonth() + n;
  const res = new Date(d.getFullYear(), targetMonth, 1);
  const maxDay = endOfMonth(res).getDate();
  res.setDate(Math.min(d.getDate(), maxDay));
  return res;
};
const subMonths = (d: Date, n: number) => addMonths(d, -n);
const getOrdinalSuffix = (day: number) => {
  if (day % 100 >= 11 && day % 100 <= 13) return "th";
  switch (day % 10) {
    case 1: return "st";
    case 2: return "nd";
    case 3: return "rd";
    default: return "th";
  }
};
const formatMonthYear = (d: Date) =>
  d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
const formatShortMonth = (d: Date) =>
  d.toLocaleDateString("en-US", { month: "short" });
const formatTime12h = (d: Date) =>
  d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
const formatFullWeekdayMonthOrdinal = (d: Date) => {
  const weekday = d.toLocaleDateString("en-US", { weekday: "long" });
  const month = d.toLocaleDateString("en-US", { month: "long" });
  const day = d.getDate();
  return `${weekday}, ${month} ${day}${getOrdinalSuffix(day)}`;
};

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

  const getSafeDate = (ts?: number | null): Date | null => {
    if (!ts) return null;
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const getDayDrafts = (day: Date) => {
    return drafts.filter((d) => {
      const activeVersion = (d.versions || []).find(v => v.id === d.activeVersionId) || (d.versions || [])[0];
      const date = getSafeDate(activeVersion?.scheduledAt || activeVersion?.createdAt || d.createdAt);
      return date ? isSameDay(date, day) : false;
    });
  };

  const selectedDateDrafts = selectedDate ? getDayDrafts(selectedDate) : [];

  return (
    <div className="max-w-6xl mx-auto py-8 px-4 sm:px-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between mb-8 gap-4">
        <div>
          <h2 className="text-3xl font-bold text-foreground tracking-tight flex items-center gap-3">
            <CalendarIcon className="w-8 h-8 text-emerald-500" />
            Content Calendar
          </h2>
          <p className="text-muted-foreground mt-1">Plan and schedule your education content</p>
        </div>
        
        <div className="flex items-center gap-2 bg-card p-1 rounded-xl border border-border shadow-sm">
          <button 
            onClick={() => setViewMode("calendar")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${viewMode === "calendar" ? "bg-emerald-500 text-white shadow-md" : "text-muted-foreground hover:bg-background"}`}
          >
            Grid
          </button>
          <button 
            onClick={() => setViewMode("list")}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${viewMode === "list" ? "bg-emerald-500 text-white shadow-md" : "text-muted-foreground hover:bg-background"}`}
          >
            List
          </button>
        </div>
        
        <div className="flex items-center gap-4 bg-card p-1.5 rounded-2xl border border-border shadow-sm self-stretch sm:self-auto">
          <button 
            onClick={prevMonth} 
            className="p-2 hover:bg-background rounded-xl transition-colors text-muted-foreground"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <span className="font-bold text-foreground min-w-[140px] text-center">
            {formatMonthYear(currentDate)}
          </span>
          <button 
            onClick={nextMonth} 
            className="p-2 hover:bg-background rounded-xl transition-colors text-muted-foreground"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
      </div>

      {viewMode === "calendar" ? (
        <div className="bg-card rounded-3xl shadow-xl shadow-black/5 border border-border overflow-hidden">
          <div className="grid grid-cols-7 border-b border-border">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
              <div key={day} className="py-4 text-center text-[10px] font-bold text-muted-foreground uppercase tracking-widest">
                {day}
              </div>
            ))}
          </div>
          
          <div className="grid grid-cols-7 gap-px bg-muted">
            {calendarDays.map((day) => {
              const dayDrafts = getDayDrafts(day);
              const isCurrentMonth = isSameMonth(day, monthStart);
              const isToday = isSameDay(day, new Date());
              
              return (
                <div 
                  key={day.toString()} 
                  onClick={() => setSelectedDate(day)}
                  className={`bg-card min-h-[80px] sm:min-h-[140px] p-2 transition-all cursor-pointer hover:bg-background/50 relative group ${!isCurrentMonth ? "bg-background/50 opacity-40" : ""}`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className={`text-xs font-bold w-7 h-7 flex items-center justify-center rounded-full transition-colors ${isToday ? "bg-emerald-500 text-white" : "text-muted-foreground group-hover:text-foreground"}`}>
                      {day.getDate()}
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
                            activeVersion?.status === "published" 
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30" 
                              : "bg-warning/10 text-warning border-warning/20"
                          }`}
                        >
                          {activeVersion?.title || "Untitled"}
                        </div>
                      );
                    })}
                    {dayDrafts.length > 3 && (
                      <div className="text-[9px] font-bold text-muted-foreground pl-2">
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
          {drafts.filter(d => {
            const activeVersion = (d.versions || []).find(v => v.id === d.activeVersionId) || (d.versions || [])[0];
            return activeVersion?.status === "scheduled" || activeVersion?.status === "published";
          }).sort((a, b) => {
            const activeA = (a.versions || []).find(v => v.id === a.activeVersionId) || (a.versions || [])[0];
            const activeB = (b.versions || []).find(v => v.id === b.activeVersionId) || (b.versions || [])[0];
            return (activeB?.scheduledAt || activeB?.createdAt) - (activeA?.scheduledAt || activeA?.createdAt);
          }).map(draft => {
            const activeVersion = (draft.versions || []).find(v => v.id === draft.activeVersionId) || (draft.versions || [])[0];
            const date = getSafeDate(activeVersion?.scheduledAt || activeVersion?.createdAt || draft.createdAt) || new Date();
            return (
              <div 
                key={draft.id}
                onClick={() => onEdit(draft)}
                className="bg-card p-6 rounded-3xl shadow-sm border border-border flex items-center gap-6 cursor-pointer hover:border-emerald-300 transition-all group"
              >
                <div className="w-16 h-16 bg-background rounded-2xl flex flex-col items-center justify-center shrink-0 border border-border">
                  <span className="text-[10px] font-bold text-muted-foreground uppercase">{formatShortMonth(date)}</span>
                  <span className="text-xl font-bold text-foreground">{date.getDate()}</span>
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    {activeVersion?.status === "published" ? (
                      <span className="text-[9px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 px-1.5 py-0.5 rounded uppercase">Published</span>
                    ) : (
                      <span className="text-[9px] font-bold text-info bg-info/10 px-1.5 py-0.5 rounded uppercase">Scheduled</span>
                    )}
                    <span className="text-[9px] font-bold text-muted-foreground uppercase">{formatTime12h(date)}</span>
                  </div>
                  <h4 className="font-bold text-foreground group-hover:text-emerald-600 transition-colors">{activeVersion?.title}</h4>
                </div>
                <ArrowRight className="w-5 h-5 text-muted-foreground group-hover:text-emerald-500 transition-all" />
              </div>
            );
          })}
          {drafts.length === 0 && (
            <div className="text-center py-20 bg-card rounded-3xl border border-border border-dashed">
              <CalendarIcon className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
              <p className="text-muted-foreground font-medium">No scheduled or published posts found.</p>
            </div>
          )}
        </div>
      )}

      {/* Detailed Day View Modal */}
      {selectedDate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-primary/60 backdrop-blur-sm">
          <div className="bg-card rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-200">
            <div className="p-6 border-b border-border flex items-center justify-between bg-background/50">
              <div>
                <h3 className="text-xl font-bold text-foreground">
                  {formatFullWeekdayMonthOrdinal(selectedDate)}
                </h3>
                <p className="text-xs text-muted-foreground font-medium">
                  {selectedDateDrafts.length} {selectedDateDrafts.length === 1 ? 'post' : 'posts'} scheduled
                </p>
              </div>
              <button 
                onClick={() => setSelectedDate(null)}
                className="p-2 hover:bg-card rounded-xl transition-all text-muted-foreground hover:text-foreground shadow-sm border border-transparent hover:border-border"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-6 max-h-[60vh] overflow-auto space-y-4">
              {selectedDateDrafts.length === 0 ? (
                <div className="text-center py-12">
                  <div className="w-16 h-16 bg-background rounded-2xl flex items-center justify-center mx-auto mb-4">
                    <CalendarIcon className="w-8 h-8 text-muted-foreground" />
                  </div>
                  <p className="text-muted-foreground font-medium">No posts scheduled for this day.</p>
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
                      className="group p-4 bg-card rounded-2xl border border-border hover:border-emerald-200 hover:shadow-md transition-all cursor-pointer flex items-center justify-between"
                    >
                      <div className="flex-1 pr-4">
                        <div className="flex items-center gap-2 mb-1.5">
                          {activeVersion?.status === "published" ? (
                            <span className="flex items-center gap-1 text-[9px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 px-1.5 py-0.5 rounded uppercase tracking-wider">
                              <CheckCircle className="w-2.5 h-2.5" /> Published
                            </span>
                          ) : (
                            <span className="flex items-center gap-1 text-[9px] font-bold text-warning bg-warning/10 px-1.5 py-0.5 rounded uppercase tracking-wider">
                              <Clock className="w-2.5 h-2.5" /> Scheduled
                            </span>
                          )}
                          <span className="text-[9px] font-bold text-muted-foreground uppercase tracking-wider">
                            {formatTime12h(getSafeDate(activeVersion?.scheduledAt || activeVersion?.createdAt || draft.createdAt) || new Date())}
                          </span>
                        </div>
                        <h4 className="text-sm font-bold text-foreground group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors line-clamp-2">
                          {activeVersion?.title || "Untitled"}
                        </h4>
                      </div>
                      <div className="w-8 h-8 rounded-full bg-background flex items-center justify-center text-muted-foreground group-hover:bg-emerald-500/15 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-all">
                        <ArrowRight className="w-4 h-4" />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            
            <div className="p-6 bg-background border-t border-border">
              <button 
                onClick={() => setSelectedDate(null)}
                className="w-full py-3 bg-card border border-border text-muted-foreground rounded-xl text-sm font-bold hover:bg-muted transition-all"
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
