import { useState } from "react";
import { Save, KeyRound, Globe, User, Plus, Trash2, Layout } from "lucide-react";
import { WPSettings, WPSite } from "../types";

export default function Settings({
  settings,
  onSave,
}: {
  settings: WPSettings;
  onSave: (s: WPSettings) => void;
}) {
  const [sites, setSites] = useState<WPSite[]>(settings.sites || []);
  const [brandVoice, setBrandVoice] = useState<string>(settings.brandVoice || "");
  const [saved, setSaved] = useState(false);

  const handleAddSite = () => {
    const newSite: WPSite = {
      id: crypto.randomUUID(),
      name: "New Site",
      wpUrl: "",
      username: "",
      appPassword: "",
    };
    setSites([...sites, newSite]);
  };

  const handleRemoveSite = (id: string) => {
    setSites(sites.filter((s) => s.id !== id));
  };

  const handleUpdateSite = (id: string, updates: Partial<WPSite>) => {
    setSites(sites.map((s) => (s.id === id ? { ...s, ...updates } : s)));
  };

  const handleSave = () => {
    onSave({ sites, brandVoice });
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  };

  return (
    <div className="max-w-4xl mx-auto py-8 px-6">
      <div className="mb-8">
        <h2 className="text-3xl font-bold text-slate-900 tracking-tight">
          Settings
        </h2>
        <p className="text-slate-500 mt-2">
          Configure your sites and AI brand voice.
        </p>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 mb-8">
        <label className="block text-sm font-bold text-slate-900 mb-2">
          Brand Voice
        </label>
        <textarea
          className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm"
          rows={4}
          value={brandVoice}
          onChange={(e) => setBrandVoice(e.target.value)}
          placeholder="Describe your brand voice (e.g., professional, witty, educational, authoritative)..."
        />
      </div>

      <div className="mb-8 flex items-center justify-between">
        <h3 className="text-xl font-bold text-slate-900">
          Multi-Site Configuration
        </h3>
        <button
          onClick={handleAddSite}
          className="flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl font-medium transition-colors"
        >
          <Plus className="w-4 h-4" />
          Add Site
        </button>
      </div>

      <div className="space-y-6">
        {sites.length === 0 ? (
          <div className="text-center py-12 bg-slate-50 rounded-2xl border border-slate-200 border-dashed">
            <Globe className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <p className="text-slate-500 font-medium">
              No sites configured yet. Add your first site to get started.
            </p>
          </div>
        ) : (
          sites.map((site) => (
            <div
              key={site.id}
              className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden"
            >
              <div className="p-6 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-4 mb-4">
                  <div className="flex items-center gap-3 flex-1">
                    <Layout className="w-5 h-5 text-emerald-500" />
                    <input
                      type="text"
                      className="text-lg font-bold text-slate-900 bg-transparent border-none focus:ring-0 p-0 w-full"
                      value={site.name}
                      onChange={(e) =>
                        handleUpdateSite(site.id, { name: e.target.value })
                      }
                      placeholder="Site Name (e.g., Teacher.co.ke)"
                    />
                  </div>
                  <button
                    onClick={() => handleRemoveSite(site.id)}
                    className="p-2 text-slate-400 hover:text-red-500 transition-colors"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-2">
                      <Globe className="w-3 h-3" /> WordPress URL
                    </label>
                    <input
                      type="url"
                      placeholder="https://teacher.co.ke"
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm"
                      value={site.wpUrl}
                      onChange={(e) =>
                        handleUpdateSite(site.id, { wpUrl: e.target.value })
                      }
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-2">
                      <User className="w-3 h-3" /> Username
                    </label>
                    <input
                      type="text"
                      placeholder="admin_user"
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all text-sm"
                      value={site.username}
                      onChange={(e) =>
                        handleUpdateSite(site.id, { username: e.target.value })
                      }
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-2">
                      <KeyRound className="w-3 h-3" /> Application Password
                    </label>
                    <input
                      type="password"
                      placeholder="xxxx xxxx xxxx xxxx"
                      className="w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none transition-all font-mono text-sm"
                      value={site.appPassword}
                      onChange={(e) =>
                        handleUpdateSite(site.id, {
                          appPassword: e.target.value,
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {sites.length > 0 && (
        <div className="mt-8 bg-white rounded-2xl shadow-sm border border-slate-200 p-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {saved ? (
              <span className="flex items-center gap-2 text-emerald-600 font-medium">
                <Save className="w-4 h-4" /> Settings saved!
              </span>
            ) : (
              <p className="text-sm text-slate-500">
                All credentials are encrypted and stored locally.
              </p>
            )}
          </div>
          <button
            onClick={handleSave}
            className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-8 py-3 rounded-xl font-bold shadow-lg shadow-emerald-500/20 transition-all active:scale-95"
          >
            <Save className="w-5 h-5" />
            Save All Configurations
          </button>
        </div>
      )}
    </div>
  );
}
