import React, { useRef, useState, useEffect } from "react";
import { 
  Image as ImageIcon, 
  Download, 
  Check, 
  Loader2, 
  Type, 
  Square,
  Layout,
  Save,
  Copy
} from "lucide-react";
import { BrandAssets, WPSite, BrandingPreset } from "../types";

const hexToRgba = (hex: string, alpha: number) => {
  if (!hex || !hex.startsWith("#")) return `rgba(0, 0, 0, ${alpha})`;
  try {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  } catch (e) {
    return `rgba(0, 0, 0, ${alpha})`;
  }
};

interface ImageBrandingProps {
  imageUrl: string;
  brandAssets?: BrandAssets;
  allSites?: WPSite[];
  globalBrandAssets?: BrandAssets;
  onBranded: (brandedUrl: string, asNew?: boolean) => void;
  onSavePreset?: (preset: BrandingPreset) => void;
  presets?: BrandingPreset[];
  mode?: "editor" | "standalone";
}

export default function ImageBranding({ 
  imageUrl, 
  brandAssets: initialBrandAssets, 
  allSites = [], 
  globalBrandAssets, 
  onBranded,
  onSavePreset,
  presets = [],
  mode = "editor"
}: ImageBrandingProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const loadedUrlRef = useRef<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [textOverlay, setTextOverlay] = useState("");
  const [position, setPosition] = useState<"bottom" | "top" | "center">("bottom");
  const [boxWidth, setBoxWidth] = useState(50); // percentage
  const [boxHeight, setBoxHeight] = useState(25); // percentage
  const [showBox, setShowBox] = useState(true);
  const [brandedResult, setBrandedResult] = useState<string | null>(null);
  const [currentBrandAssets, setCurrentBrandAssets] = useState<BrandAssets | undefined>(initialBrandAssets);
  const [selectedBrandId, setSelectedBrandId] = useState<string>("initial");
  const [presetName, setPresetName] = useState("");

  useEffect(() => {
    if (selectedBrandId === "initial") {
      setCurrentBrandAssets(initialBrandAssets);
    }
  }, [initialBrandAssets, selectedBrandId]);

  const [showDate, setShowDate] = useState(false);
  const [datePosition, setDatePosition] = useState<"bottom-right" | "bottom-left" | "top-right" | "top-left">("bottom-right");
  const [dateColor, setDateColor] = useState("#ffffff");
  const [showDateBox, setShowDateBox] = useState(false);
  const [dateBoxColor, setDateBoxColor] = useState("#000000");
  const [specificText, setSpecificText] = useState("");
  const [showSpecificText, setShowSpecificText] = useState(false);
  const [specificTextPosition, setSpecificTextPosition] = useState<"top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right">("top-center");
  const [specificTextColor, setSpecificTextColor] = useState("#ffffff");
  const [specificTextBoxColor, setSpecificTextBoxColor] = useState("#000000");

  const handleLoadPreset = (preset: BrandingPreset) => {
    setCurrentBrandAssets(preset.brandAssets);
    setTextOverlay(preset.textOverlay);
    setPosition(preset.position);
    setBoxWidth(preset.boxWidth);
    setBoxHeight(preset.boxHeight);
    setShowBox(preset.showBox);
    setShowDate(preset.showDate);
    setDatePosition(preset.datePosition);
    setDateColor(preset.dateColor);
    setSpecificText(preset.specificText);
    setShowSpecificText(preset.showSpecificText);
    setSpecificTextPosition(preset.specificTextPosition);
    setSpecificTextColor(preset.specificTextColor);
    setSpecificTextBoxColor(preset.specificTextBoxColor);
  };

  const handleDownload = () => {
    if (!brandedResult) return;
    const link = document.createElement("a");
    link.href = brandedResult;
    link.download = `branded-image-${Date.now()}.jpg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const loadMainImage = async () => {
    if (!imageUrl) throw new Error("No image URL provided");
    if (imgRef.current && loadedUrlRef.current === imageUrl && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      return imgRef.current;
    }

    const img = new Image();
    const isRemote = imageUrl.startsWith("http");
    if (isRemote) {
      img.crossOrigin = "anonymous";
    }

    const proxyUrl = isRemote ? `/api/proxy-image?url=${encodeURIComponent(imageUrl)}` : imageUrl;
    img.src = proxyUrl;

    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => {
        if (isRemote) {
          img.onerror = () => reject(new Error(`Failed to load image from ${imageUrl}`));
          img.src = imageUrl;
        } else {
          reject(new Error("Failed to load local image data"));
        }
      };
    });
    imgRef.current = img;
    loadedUrlRef.current = imageUrl;
    return img;
  };

  const wrapText = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number) => {
    const trimmed = text.trim();
    if (!trimmed) return [];
    const words = trimmed.split(/\s+/);
    const lines: string[] = [];
    let currentLine = words[0];

    for (let i = 1; i < words.length; i++) {
      const word = words[i];
      const width = ctx.measureText(currentLine + " " + word).width;
      if (width < maxWidth) {
        currentLine += " " + word;
      } else {
        lines.push(currentLine);
        currentLine = word;
      }
    }
    lines.push(currentLine);
    return lines;
  };

  const processImage = async () => {
    if (!canvasRef.current) return;
    setIsProcessing(true);
    setLoadError(null);

    try {
      const img = await loadMainImage();
      const canvas = canvasRef.current;
      if (!canvas) {
        console.warn("Canvas element is no longer available/unmounted, skipping branding.");
        return;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      canvas.width = img.width;
      canvas.height = img.height;
      ctx.drawImage(img, 0, 0);

      // Add Border
      if (currentBrandAssets?.borderStyle && currentBrandAssets.borderStyle !== "none") {
        const borderWidth = currentBrandAssets.borderStyle === "thick" ? 90 : 10;
        ctx.strokeStyle = currentBrandAssets.primaryColor || "#10b981";
        ctx.lineWidth = borderWidth;
        ctx.strokeRect(borderWidth / 2, borderWidth / 2, canvas.width - borderWidth, canvas.height - borderWidth);
      }

      // Add Logo
      if (currentBrandAssets?.logoUrl) {
        const logo = new Image();
        if (currentBrandAssets.logoUrl.startsWith("http")) logo.crossOrigin = "anonymous";
        const logoProxyUrl = currentBrandAssets.logoUrl.startsWith("http") ? `/api/proxy-image?url=${encodeURIComponent(currentBrandAssets.logoUrl)}` : currentBrandAssets.logoUrl;
        logo.src = logoProxyUrl;
        await new Promise((resolve) => { logo.onload = resolve; logo.onerror = resolve; });
        if (logo.complete && logo.naturalWidth > 0) {
          const logoSizePercent = currentBrandAssets.logoSize || 15;
          const logoWidth = canvas.width * (logoSizePercent / 100);
          const logoHeight = (logo.height / logo.width) * logoWidth;
          ctx.drawImage(logo, canvas.width - logoWidth - 40, 40, logoWidth, logoHeight);
        }
      }

      // Add Date
      if (showDate) {
        const dateStr = new Date().toLocaleDateString();
        const fontSize = Math.floor(canvas.height * 0.03);
        ctx.font = `${fontSize}px ${currentBrandAssets?.fontFamily || "sans-serif"}`;
        
        const textWidth = ctx.measureText(dateStr).width;
        const textHeight = fontSize;
        
        let dx = datePosition.includes("right") ? canvas.width - 40 : 40;
        let dy = datePosition.includes("bottom") ? canvas.height - 40 : 40;
        
        if (datePosition.includes("right")) dx -= textWidth;
        if (datePosition.includes("bottom")) dy -= textHeight;

        // Draw Date Box
        if (showDateBox) {
          ctx.fillStyle = hexToRgba(dateBoxColor, 0.6);
          ctx.beginPath();
          ctx.roundRect(dx - 10, dy - 10, textWidth + 20, textHeight + 20, 5);
          ctx.fill();
        }

        ctx.fillStyle = dateColor;
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        
        ctx.fillText(dateStr, dx, dy);
      }

      // Add Text Box and Text
      if (textOverlay) {
        const targetWidth = canvas.width * (boxWidth / 100);
        const targetHeight = canvas.height * (boxHeight / 100);
        const padding = targetWidth * 0.05;
        const availableWidth = targetWidth - (padding * 2);
        const availableHeight = targetHeight - (padding * 2);

        let x = (canvas.width - targetWidth) / 2;
        let y;
        if (position === "top") {
          y = 80;
        } else if (position === "center") {
          y = (canvas.height - targetHeight) / 2;
        } else { // bottom
          y = canvas.height - targetHeight - 40;
        }

        // Draw Box Background
        if (showBox) {
          ctx.fillStyle = currentBrandAssets?.boxColor ? hexToRgba(currentBrandAssets.boxColor, 0.6) : "rgba(0, 0, 0, 0.6)";
          ctx.beginPath();
          ctx.roundRect(x, y, targetWidth, targetHeight, 10);
          ctx.fill();
        }

        // Auto-resize text logic
        let fontSize = Math.floor(canvas.height * 0.1); // Start large
        ctx.font = `bold ${fontSize}px ${currentBrandAssets?.fontFamily || "sans-serif"}`;
        
        let lines = wrapText(ctx, textOverlay, availableWidth);
        let totalHeight = lines.length * (fontSize * 1.2);

        while ((totalHeight > availableHeight || fontSize > 10) && fontSize > 8) {
          fontSize -= 2;
          ctx.font = `bold ${fontSize}px ${currentBrandAssets?.fontFamily || "sans-serif"}`;
          lines = wrapText(ctx, textOverlay, availableWidth);
          totalHeight = lines.length * (fontSize * 1.2);
          if (totalHeight <= availableHeight) break;
        }

        ctx.fillStyle = currentBrandAssets?.textColor || "white";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        
        const startY = y + (targetHeight / 2) - ((lines.length - 1) * (fontSize * 1.2) / 2);
        lines.forEach((line, i) => {
          ctx.fillText(line, x + (targetWidth / 2), startY + (i * fontSize * 1.2));
        });

        // Draw Specific Text
        if (showSpecificText && specificText) {
          const specFontSize = Math.floor(canvas.height * 0.02);
          ctx.font = `italic ${specFontSize}px ${currentBrandAssets?.fontFamily || "sans-serif"}`;
          ctx.fillStyle = specificTextColor;
          
          let textAlign: CanvasTextAlign = "center";
          let textBaseline: CanvasTextBaseline = "top";
          let sx = x + targetWidth / 2;
          let sy = y + 10; 

          if (specificTextPosition.includes("left")) {
            textAlign = "left";
            sx = x + 10;
          } else if (specificTextPosition.includes("right")) {
            textAlign = "right";
            sx = x + targetWidth - 10;
          }

          if (specificTextPosition.includes("bottom")) {
            textBaseline = "bottom";
            sy = y + targetHeight - 10;
          }
          
          ctx.textAlign = textAlign;
          ctx.textBaseline = textBaseline;
          ctx.fillText(specificText, sx, sy);
        }
      }

      const brandedUrl = canvas.toDataURL("image/jpeg", 0.85);
      setBrandedResult(brandedUrl);
    } catch (err: any) {
      console.error("Branding error:", err);
      setLoadError(err?.message || "Failed to load image for branding.");
    } finally {
      setIsProcessing(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      processImage();
    }, 300); // Debounce to prevent freezing
    return () => clearTimeout(timer);
  }, [imageUrl, currentBrandAssets, textOverlay, position, boxWidth, boxHeight, showBox, showDate, datePosition, dateColor, showDateBox, dateBoxColor, specificText, showSpecificText, specificTextPosition, specificTextColor, specificTextBoxColor]);

  const handleBrandChange = (id: string) => {
    setSelectedBrandId(id);
    if (id === "initial") {
      setCurrentBrandAssets(initialBrandAssets);
    } else if (id === "global") {
      setCurrentBrandAssets(globalBrandAssets);
    } else {
      const site = allSites.find(s => s.id === id);
      setCurrentBrandAssets(site?.brandAssets);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-primary rounded-2xl overflow-hidden relative aspect-video max-h-[420px] flex items-center justify-center shadow-inner">
        <canvas ref={canvasRef} className="max-w-full max-h-full object-contain" />
        {loadError && !isProcessing && (
          <div className="absolute inset-0 bg-slate-900/90 flex flex-col items-center justify-center p-6 text-center gap-3">
            <p className="text-xs font-semibold text-red-300 max-w-sm">{loadError}</p>
            <button
              type="button"
              onClick={() => { loadedUrlRef.current = null; processImage(); }}
              className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors"
            >
              Retry Load
            </button>
          </div>
        )}
        {isProcessing && (
          <div className="absolute inset-0 bg-primary/50 flex items-center justify-center backdrop-blur-sm">
            <Loader2 className="w-8 h-8 text-emerald-500 animate-spin" />
          </div>
        )}
        {brandedResult && !isProcessing && !loadError && (
          <button 
            onClick={handleDownload}
            className="absolute top-4 right-4 p-2 bg-white/20 hover:bg-white/40 text-white rounded-full backdrop-blur-md transition-all shadow-lg"
            title="Download Branded Image"
          >
            <Download className="w-5 h-5" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Select Brand Assets</label>
            <select
              value={selectedBrandId}
              onChange={(e) => handleBrandChange(e.target.value)}
              className="w-full bg-card text-foreground border border-border rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-emerald-500/20 outline-none"
            >
              <option value="initial">Current Draft Site Brand</option>
              <option value="global">Global Default Brand</option>
              {allSites.filter(s => s.brandAssets).map(site => (
                <option key={site.id} value={site.id}>{site.name} Brand</option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Text Overlay</label>
            <input
              type="text"
              value={textOverlay}
              onChange={(e) => setTextOverlay(e.target.value)}
              placeholder="Add a brand message..."
              className="w-full bg-card text-foreground border border-border rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-emerald-500/20 outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Text Position</label>
            <div className="flex gap-2">
              {(["top", "center", "bottom"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPosition(p)}
                  className={`flex-1 py-1.5 rounded-lg text-[10px] font-bold uppercase transition-all ${position === p ? "bg-emerald-500 text-white" : "bg-card text-muted-foreground border border-border hover:bg-background hover:text-foreground"}`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Specific Text</label>
              <button 
                type="button"
                onClick={() => setShowSpecificText(!showSpecificText)}
                className={`text-[10px] font-bold uppercase px-2.5 py-1 rounded ${showSpecificText ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}
              >
                {showSpecificText ? "On" : "Off"}
              </button>
            </div>
            {showSpecificText && (
              <div className="space-y-2">
                <input
                  type="text"
                  value={specificText}
                  onChange={(e) => setSpecificText(e.target.value)}
                  placeholder="Additional text..."
                  className="w-full bg-card text-foreground border border-border rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-emerald-500/20 outline-none"
                />
                <div className="grid grid-cols-3 gap-2">
                  {(["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setSpecificTextPosition(p)}
                      className={`py-1 rounded-lg text-[8px] font-bold uppercase transition-all ${specificTextPosition === p ? "bg-emerald-500 text-white" : "bg-card text-muted-foreground border border-border hover:bg-background"}`}
                    >
                      {p.replace("-", " ")}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex items-center gap-2">
                    <label className="text-[10px] font-bold text-muted-foreground">Text:</label>
                    <input type="color" value={specificTextColor} onChange={(e) => setSpecificTextColor(e.target.value)} className="h-6 w-full rounded cursor-pointer" />
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-[10px] font-bold text-muted-foreground">Box:</label>
                    <input type="color" value={specificTextBoxColor} onChange={(e) => setSpecificTextBoxColor(e.target.value)} className="h-6 w-full rounded cursor-pointer" />
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 pt-4 border-t border-border">
            <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Load Preset</label>
            <select
              onChange={(e) => {
                const preset = presets.find(p => p.id === e.target.value);
                if (preset) {
                  handleLoadPreset(preset);
                }
              }}
              className="w-full bg-card text-foreground border border-border rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-emerald-500/20 outline-none"
            >
              <option value="">Select a preset...</option>
              {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>

          <div className="space-y-2 pt-4 border-t border-border">
            <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Save as Preset</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="Preset name..."
                className="flex-1 bg-card text-foreground border border-border rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-emerald-500/20 outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  if (!presetName) return;
                  const newPreset = {
                    id: Date.now().toString(),
                    name: presetName,
                    brandAssets: currentBrandAssets || {},
                    textOverlay,
                    position,
                    boxWidth,
                    boxHeight,
                    showBox,
                    showDate,
                    datePosition,
                    dateColor,
                    specificText,
                    showSpecificText,
                    specificTextPosition,
                    specificTextColor,
                    specificTextBoxColor,
                  };
                  if (onSavePreset) {
                    onSavePreset(newPreset);
                  }
                  setPresetName("");
                }}
                className="bg-emerald-600 text-white px-4 py-2 rounded-lg text-xs font-bold hover:bg-emerald-700"
              >
                Save
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Date Overlay</label>
            <button 
              type="button"
              onClick={() => setShowDate(!showDate)}
              className={`text-[10px] font-bold uppercase px-2.5 py-1 rounded ${showDate ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}
            >
              {showDate ? "Date On" : "Date Off"}
            </button>
          </div>
          {showDate && (
            <div className="grid grid-cols-2 gap-2">
              {(["top-left", "top-right", "bottom-left", "bottom-right"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setDatePosition(p)}
                  className={`py-1 rounded-lg text-[10px] font-bold uppercase transition-all ${datePosition === p ? "bg-emerald-500 text-white" : "bg-card text-muted-foreground border border-border hover:bg-background"}`}
                >
                  {p.replace("-", " ")}
                </button>
              ))}
              <div className="col-span-2 flex items-center gap-2">
                <label className="text-[10px] font-bold text-muted-foreground">Color:</label>
                <input type="color" value={dateColor} onChange={(e) => setDateColor(e.target.value)} className="h-6 w-full rounded cursor-pointer" />
              </div>
              <div className="col-span-2 flex items-center justify-between">
                <label className="text-[10px] font-bold text-muted-foreground">Show Box:</label>
                <button 
                  type="button"
                  onClick={() => setShowDateBox(!showDateBox)}
                  className={`text-[10px] font-bold uppercase px-2 py-1 rounded ${showDateBox ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}
                >
                  {showDateBox ? "Box On" : "Box Off"}
                </button>
              </div>
              {showDateBox && (
                <div className="col-span-2 flex items-center gap-2">
                  <label className="text-[10px] font-bold text-muted-foreground">Box Color:</label>
                  <input type="color" value={dateBoxColor} onChange={(e) => setDateBoxColor(e.target.value)} className="h-6 w-full rounded cursor-pointer" />
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between">
            <label className="block text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Textbox Size</label>
            <button 
              type="button"
              onClick={() => setShowBox(!showBox)}
              className={`text-[10px] font-bold uppercase px-2.5 py-1 rounded ${showBox ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}
            >
              {showBox ? "Box On" : "Box Off"}
            </button>
          </div>
          
          <div className="space-y-3">
            <div className="flex justify-between text-[10px] font-medium text-muted-foreground">
              <span>Width: {boxWidth}%</span>
            </div>
            <input 
              type="range" 
              min="20" 
              max="90" 
              value={boxWidth} 
              onChange={(e) => setBoxWidth(parseInt(e.target.value))}
              className="w-full h-1.5 bg-muted rounded-lg appearance-none cursor-pointer accent-emerald-500"
            />
            
            <div className="flex justify-between text-[10px] font-medium text-muted-foreground mt-2">
              <span>Height: {boxHeight}%</span>
            </div>
            <input 
              type="range" 
              min="10" 
              max="60" 
              value={boxHeight} 
              onChange={(e) => setBoxHeight(parseInt(e.target.value))}
              className="w-full h-1.5 bg-muted rounded-lg appearance-none cursor-pointer accent-emerald-500"
            />
          </div>
        </div>
      </div>

      {mode === "editor" ? (
        <div className="flex flex-col sm:flex-row items-center justify-between p-4 bg-emerald-500/10 rounded-2xl border border-emerald-500/25 gap-4">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-emerald-500/20 flex items-center justify-center shrink-0">
              <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <p className="text-xs text-emerald-700 dark:text-emerald-300 font-medium">
              Branding applied successfully. Choose how to save.
            </p>
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => {
                if (brandedResult) {
                  onBranded(brandedResult, false);
                }
              }}
              disabled={!brandedResult || isProcessing}
              className="flex-1 sm:flex-none bg-emerald-600 text-white px-4 py-2 rounded-xl text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 transition-all shadow-md flex items-center justify-center gap-2"
            >
              <Save className="w-4 h-4" />
              Apply & Replace
            </button>
            <button
              type="button"
              onClick={() => {
                if (brandedResult) {
                  onBranded(brandedResult, true); 
                }
              }}
              disabled={!brandedResult || isProcessing}
              className="flex-1 sm:flex-none bg-card text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 px-4 py-2 rounded-xl text-xs font-bold hover:bg-emerald-500/10 disabled:opacity-50 transition-all shadow-sm flex items-center justify-center gap-2"
            >
              <Copy className="w-4 h-4" />
              Apply as New
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row items-center justify-between p-4 bg-muted/40 rounded-2xl border border-border gap-3">
          <p className="text-xs text-muted-foreground font-medium">
            Export locally or upload directly to your selected WordPress site.
          </p>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleDownload}
              disabled={!brandedResult || isProcessing}
              className="flex-1 sm:flex-none bg-card text-foreground border border-border px-4 py-2 rounded-xl text-xs font-bold hover:bg-muted disabled:opacity-50 transition-all flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              Download JPG
            </button>
            <button
              type="button"
              onClick={() => {
                if (brandedResult) {
                  onBranded(brandedResult, false);
                }
              }}
              disabled={!brandedResult || isProcessing}
              className="flex-1 sm:flex-none bg-emerald-600 text-white px-4 py-2 rounded-xl text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 transition-all shadow-sm flex items-center justify-center gap-2"
            >
              <Save className="w-4 h-4" />
              Upload to WordPress
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
