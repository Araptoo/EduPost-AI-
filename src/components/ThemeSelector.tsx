import React from "react";
import { Sun, Moon, Monitor } from "lucide-react";
import { ThemeMode } from "../lib/theme";

interface ThemeSelectorProps {
  mode: ThemeMode;
  onChange: (mode: ThemeMode) => void;
  variant?: "sidebar" | "card" | "compact";
  collapsed?: boolean;
}

export const ThemeSelector: React.FC<ThemeSelectorProps> = ({
  mode,
  onChange,
  variant = "card",
  collapsed = false,
}) => {
  if (variant === "compact") {
    const nextMode: ThemeMode = mode === "light" ? "dark" : mode === "dark" ? "system" : "light";
    const Icon = mode === "light" ? Sun : mode === "dark" ? Moon : Monitor;
    const label = mode === "light" ? "Light" : mode === "dark" ? "Dark" : "Auto";
    return (
      <button
        type="button"
        onClick={() => onChange(nextMode)}
        title={`Theme: ${label} (click to switch)`}
        className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors flex items-center gap-1.5 text-xs font-bold"
      >
        <Icon className="w-4 h-4 shrink-0" />
        {!collapsed && <span className="hidden sm:inline">{label}</span>}
      </button>
    );
  }

  if (variant === "sidebar") {
    if (collapsed) {
      const nextMode: ThemeMode = mode === "light" ? "dark" : mode === "dark" ? "system" : "light";
      const Icon = mode === "light" ? Sun : mode === "dark" ? Moon : Monitor;
      return (
        <button
          type="button"
          onClick={() => onChange(nextMode)}
          title={`Theme: ${mode} (click to cycle)`}
          className="w-full flex items-center justify-center p-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors"
        >
          <Icon className="w-4 h-4" />
        </button>
      );
    }

    return (
      <div className="bg-black/15 rounded-xl p-1 flex items-center gap-1 border border-white/10" role="group" aria-label="Theme selector">
        {(
          [
            { id: "light", label: "Light", Icon: Sun },
            { id: "dark", label: "Dark", Icon: Moon },
            { id: "system", label: "Auto", Icon: Monitor },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => onChange(id)}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-[11px] font-bold transition-all ${
              mode === id
                ? "bg-white text-indigo-700 shadow-sm"
                : "text-white/75 hover:text-white hover:bg-white/10"
            }`}
          >
            <Icon className="w-3.5 h-3.5 shrink-0" />
            <span>{label}</span>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Color theme mode">
      {(
        [
          { id: "light", label: "Light Mode", desc: "High-contrast daylight", Icon: Sun },
          { id: "dark", label: "Dark Mode", desc: "Low-glare eye comfort", Icon: Moon },
          { id: "system", label: "System Auto", desc: "Follows device setting", Icon: Monitor },
        ] as const
      ).map(({ id, label, desc, Icon }) => {
        const active = mode === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onChange(id)}
            className={`p-3 rounded-xl border-2 text-left transition-all ${
              active
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border bg-background text-muted-foreground hover:border-border-dark hover:text-foreground"
            }`}
          >
            <div className="flex items-center gap-2 mb-1">
              <Icon className={`w-4 h-4 ${active ? "text-primary" : "text-muted-foreground"}`} />
              <span className="text-xs font-bold text-foreground">{label}</span>
            </div>
            <p className="text-[10px] text-muted-foreground leading-snug">{desc}</p>
          </button>
        );
      })}
    </div>
  );
};

export default ThemeSelector;
