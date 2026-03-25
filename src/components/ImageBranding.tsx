import React, { useRef, useState, useEffect } from "react";
import { 
  Image as ImageIcon, 
  Download, 
  Check, 
  Loader2, 
  Type, 
  Square,
  Layout
} from "lucide-react";
import { BrandAssets } from "../types";

interface ImageBrandingProps {
  imageUrl: string;
  brandAssets?: BrandAssets;
  onBranded: (brandedUrl: string) => void;
}

export default function ImageBranding({ imageUrl, brandAssets, onBranded }: ImageBrandingProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [textOverlay, setTextOverlay] = useState("");
  const [position, setPosition] = useState<"bottom" | "top" | "center">("bottom");
  const [brandedResult, setBrandedResult] = useState<string | null>(null);

  const processImage = async () => {
    if (!canvasRef.current) return;
    setIsProcessing(true);

    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = imageUrl;

    await new Promise((resolve) => {
      img.onload = resolve;
      img.onerror = resolve;
    });

    if (!img.complete || img.naturalWidth === 0) {
      setIsProcessing(false);
      return;
    }

    // Set canvas size to image size
    canvas.width = img.width;
    canvas.height = img.height;

    // Draw original image
    ctx.drawImage(img, 0, 0);

    // Add Border if specified
    if (brandAssets?.borderStyle && brandAssets.borderStyle !== "none") {
      const borderWidth = brandAssets.borderStyle === "thick" ? 40 : 20;
      ctx.strokeStyle = brandAssets.primaryColor || "#10b981";
      ctx.lineWidth = borderWidth;
      ctx.strokeRect(borderWidth / 2, borderWidth / 2, canvas.width - borderWidth, canvas.height - borderWidth);
    }

    // Add Logo if specified
    if (brandAssets?.logoUrl) {
      const logo = new Image();
      logo.crossOrigin = "anonymous";
      logo.src = brandAssets.logoUrl;
      
      await new Promise((resolve) => {
        logo.onload = resolve;
        logo.onerror = resolve; // Continue even if logo fails
      });

      if (logo.complete && logo.naturalWidth > 0) {
        const logoWidth = canvas.width * 0.15;
        const logoHeight = (logo.height / logo.width) * logoWidth;
        ctx.drawImage(logo, canvas.width - logoWidth - 40, 40, logoWidth, logoHeight);
      }
    }

    // Add Text Overlay
    if (textOverlay) {
      ctx.font = `bold ${Math.floor(canvas.width * 0.04)}px ${brandAssets?.fontFamily || "sans-serif"}`;
      ctx.fillStyle = "white";
      ctx.textAlign = "center";
      ctx.shadowColor = "rgba(0,0,0,0.5)";
      ctx.shadowBlur = 10;
      
      let y = canvas.height - 100;
      if (position === "top") y = 100;
      if (position === "center") y = canvas.height / 2;

      ctx.fillText(textOverlay, canvas.width / 2, y);
    }

    const brandedUrl = canvas.toDataURL("image/jpeg", 0.9);
    setBrandedResult(brandedUrl);
    setIsProcessing(false);
  };

  useEffect(() => {
    processImage();
  }, [imageUrl, brandAssets, textOverlay, position]);

  return (
    <div className="space-y-4">
      <div className="bg-primary rounded-2xl overflow-hidden relative aspect-video flex items-center justify-center">
        <canvas ref={canvasRef} className="max-w-full max-h-full object-contain" />
        {isProcessing && (
          <div className="absolute inset-0 bg-primary/50 flex items-center justify-center">
            <Loader2 className="w-8 h-8 text-emerald-500 animate-spin" />
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-3">
          <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Text Overlay</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={textOverlay}
              onChange={(e) => setTextOverlay(e.target.value)}
              placeholder="Add a brand message..."
              className="flex-1 bg-card border border-border rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-emerald-500/20 outline-none"
            />
          </div>
        </div>
        <div className="space-y-3">
          <label className="block text-[10px] font-bold text-primary-foreground/70 uppercase tracking-widest">Text Position</label>
          <div className="flex gap-2">
            {(["top", "center", "bottom"] as const).map((p) => (
              <button
                key={p}
                onClick={() => setPosition(p)}
                className={`flex-1 py-2 rounded-lg text-[10px] font-bold uppercase transition-all ${position === p ? "bg-emerald-500 text-white" : "bg-card text-muted-foreground border border-border hover:bg-background"}`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between p-3 bg-emerald-50 rounded-xl border border-emerald-100">
        <div className="flex items-center gap-2">
          <Check className="w-4 h-4 text-emerald-500" />
          <p className="text-[10px] text-emerald-700 font-medium">
            Preview branding based on your assets in Settings.
          </p>
        </div>
        <button
          onClick={() => {
            if (brandedResult) {
              onBranded(brandedResult);
            }
          }}
          disabled={!brandedResult || isProcessing}
          className="bg-emerald-600 text-white px-4 py-1.5 rounded-lg text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 transition-colors"
        >
          Apply Branding
        </button>
      </div>
    </div>
  );
}
