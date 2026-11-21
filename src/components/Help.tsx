import React, { useState } from "react";
import { Book, ChevronDown, ChevronUp, Search, PlayCircle, FileText, Settings, PenTool, Users, Image as ImageIcon } from "lucide-react";

interface FAQ {
  question: string;
  answer: React.ReactNode;
}

const faqs: FAQ[] = [
  {
    question: "How do I generate a new article?",
    answer: "Go to the Dashboard and click 'Generate New Article'. Enter your topic, select the target site, choose a persona, and configure the length and tone. Click 'Generate' and the AI will create a draft for you."
  },
  {
    question: "How do I connect my WordPress site?",
    answer: "Navigate to Settings > Sites. Click 'Add Site' and enter your WordPress URL, an Application Password (generated in your WordPress user profile), and your username. This allows the app to publish directly to your site."
  },
  {
    question: "What is a Persona?",
    answer: "A Persona is a predefined set of instructions that tells the AI how to write. It includes the tone of voice, target audience, and specific writing guidelines. Super Admins can create and manage personas in the 'Personas' tab."
  },
  {
    question: "How does the Bulk Generator work?",
    answer: "The Bulk Generator allows you to create multiple articles at once. Upload a CSV file with topics, or enter them manually. The system will process them in the background and save them as drafts."
  },
  {
    question: "How do I apply branding to images?",
    answer: "In the Article Editor, under 'Visual Suggestions', click the 'Brand' button on any generated or uploaded image. This will apply your site's specific logo, border, and colors as configured in Settings > Branding."
  },
  {
    question: "How can I track competitor content?",
    answer: "Go to the Competitors tab and enter the URLs of your competitors. The AI will analyze their recent content and suggest topics you might be missing (Content Gap Analysis)."
  }
];

export default function Help() {
  const [searchQuery, setSearchQuery] = useState("");
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(null);

  const filteredFaqs = faqs.filter(faq => 
    faq.question.toLowerCase().includes(searchQuery.toLowerCase()) || 
    (typeof faq.answer === 'string' && faq.answer.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  return (
    <div className="max-w-5xl mx-auto space-y-8 animate-in fade-in duration-500">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-foreground tracking-tight">Help & Documentation</h1>
          <p className="text-muted-foreground mt-2">Learn how to use the teacher.co.ke AI Assistant effectively.</p>
        </div>
      </div>

      <div className="bg-card rounded-2xl shadow-sm border border-border p-8">
        <div className="relative max-w-2xl mx-auto mb-12">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
          <input
            type="text"
            placeholder="Search for help..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-12 pr-4 py-4 bg-background border border-border rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-12">
          <div className="p-6 bg-info/10 rounded-2xl border border-info/20">
            <div className="w-12 h-12 bg-info/20 rounded-xl flex items-center justify-center mb-4">
              <PenTool className="w-6 h-6 text-info" />
            </div>
            <h3 className="font-bold text-foreground mb-2">Content Creation</h3>
            <p className="text-sm text-muted-foreground">Learn how to generate, edit, and optimize articles using AI.</p>
          </div>
          <div className="p-6 bg-info/10 rounded-2xl border border-info/20">
            <div className="w-12 h-12 bg-info/20 rounded-xl flex items-center justify-center mb-4">
              <ImageIcon className="w-6 h-6 text-info" />
            </div>
            <h3 className="font-bold text-foreground mb-2">Visuals & Branding</h3>
            <p className="text-sm text-muted-foreground">Master image generation and applying your brand identity.</p>
          </div>
          <div className="p-6 bg-emerald-500/10 rounded-2xl border border-emerald-500/20">
            <div className="w-12 h-12 bg-emerald-500/20 rounded-xl flex items-center justify-center mb-4">
              <Settings className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
            </div>
            <h3 className="font-bold text-foreground mb-2">Configuration</h3>
            <p className="text-sm text-muted-foreground">Set up WordPress sites, personas, and API settings.</p>
          </div>
        </div>

        <h2 className="text-xl font-bold text-foreground mb-6">Frequently Asked Questions</h2>
        <div className="space-y-4">
          {filteredFaqs.length === 0 ? (
            <p className="text-muted-foreground text-center py-8">No results found for "{searchQuery}".</p>
          ) : (
            filteredFaqs.map((faq, index) => (
              <div 
                key={index} 
                className="border border-border rounded-xl overflow-hidden transition-all duration-200"
              >
                <button
                  onClick={() => setOpenFaqIndex(openFaqIndex === index ? null : index)}
                  className="w-full flex items-center justify-between p-4 bg-card hover:bg-background text-left"
                >
                  <span className="font-medium text-foreground">{faq.question}</span>
                  {openFaqIndex === index ? (
                    <ChevronUp className="w-5 h-5 text-muted-foreground" />
                  ) : (
                    <ChevronDown className="w-5 h-5 text-muted-foreground" />
                  )}
                </button>
                {openFaqIndex === index && (
                  <div className="p-4 bg-background border-t border-border text-muted-foreground text-sm leading-relaxed">
                    {faq.answer}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
