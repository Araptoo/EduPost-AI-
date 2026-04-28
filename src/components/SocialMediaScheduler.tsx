import { useState } from "react";
import { Send, Loader2 } from "lucide-react";

export default function SocialMediaScheduler({ article, onSchedule }: { article: { title: string; content: string }, onSchedule: (platform: string, content: string, scheduledAt: string) => void }) {
  const [platform, setPlatform] = useState("twitter");
  const [scheduledAt, setScheduledAt] = useState("");
  const [isScheduling, setIsScheduling] = useState(false);

  const handleSchedule = () => {
    setIsScheduling(true);
    // Logic to schedule post
    onSchedule(platform, article.title, scheduledAt);
    setIsScheduling(false);
  };

  return (
    <div className="bg-card rounded-2xl shadow-sm border border-border p-6">
      <h3 className="text-sm font-bold text-foreground mb-4">Social Media Scheduler</h3>
      <select value={platform} onChange={(e) => setPlatform(e.target.value)} className="w-full bg-background border border-border rounded-lg p-2 mb-2 text-sm">
        <option value="twitter">Twitter</option>
        <option value="whatsapp">WhatsApp</option>
        <option value="facebook">Facebook</option>
      </select>
      <input type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} className="w-full bg-background border border-border rounded-lg p-2 mb-2 text-sm" />
      <button onClick={handleSchedule} disabled={isScheduling} className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-primary text-white rounded-lg text-sm font-bold hover:bg-primary-hover transition-all">
        {isScheduling ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        Schedule Post
      </button>
    </div>
  );
}
