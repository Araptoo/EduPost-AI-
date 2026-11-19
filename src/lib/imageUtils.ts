import { ImageOptimizationSettings } from "../types";

export const slugifySeoFileName = (
  hint: string,
  extension = "webp",
  fallbackPrefix = "eduauto-image"
): string => {
  const cleanExt = extension.replace(/[^a-z0-9]/gi, "").toLowerCase() || "webp";
  const base = (hint || "")
    .toLowerCase()
    .replace(/\.[^/.]+$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const slug = base || `${fallbackPrefix}-${Date.now().toString(36)}`;
  return `${slug}.${cleanExt}`;
};

export interface OptimizedImageResult {
  file: File;
  base64: string;
  mimeType: string;
  originalSizeKB: number;
  optimizedSizeKB: number;
  wasOptimized: boolean;
}

export const optimizeBase64Image = async (
  base64Data: string,
  settings?: ImageOptimizationSettings,
  forceOptimize = true
): Promise<{
  base64: string;
  mimeType: string;
  originalSizeKB: number;
  optimizedSizeKB: number;
  wasOptimized: boolean;
}> => {
  const rawBody = base64Data.includes(",") ? base64Data.split(",")[1] : base64Data;
  const originalSizeKB = Math.max(1, Math.round(((rawBody.length * 3) / 4) / 1024));
  const mimeMatch = base64Data.match(/^data:(image\/[\w+.-]+);base64,/i);
  const originalMime = mimeMatch ? mimeMatch[1].toLowerCase() : "image/png";

  const activeSettings: ImageOptimizationSettings = {
    enabled: true,
    maxWidth: settings?.maxWidth && settings.maxWidth > 0 ? settings.maxWidth : 1400,
    maxSizeKB: settings?.maxSizeKB && settings.maxSizeKB > 0 ? settings.maxSizeKB : 450,
    format: settings?.format || "webp",
  };

  // Skip re-encoding only when optimization is explicitly disabled AND file is already small
  if (!forceOptimize && settings && !settings.enabled && originalSizeKB <= 800) {
    return {
      base64: base64Data,
      mimeType: originalMime,
      originalSizeKB,
      optimizedSizeKB: originalSizeKB,
      wasOptimized: false,
    };
  }

  return new Promise((resolve, reject) => {
    const img = new Image();

    img.onload = () => {
      const canvas = document.createElement("canvas");
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;

      if (width > activeSettings.maxWidth) {
        height = Math.round((height * activeSettings.maxWidth) / width);
        width = activeSettings.maxWidth;
      }

      canvas.width = Math.max(1, width);
      canvas.height = Math.max(1, height);

      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Failed to get canvas context"));
        return;
      }

      // Preserve white background when converting transparent PNGs to JPEG
      if (activeSettings.format === "jpeg") {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const targetMimeType = `image/${activeSettings.format}`;
      let quality = 0.84;
      let bestBase64 = canvas.toDataURL(targetMimeType, quality);

      // Fallback if browser doesn't support requested format (e.g. falls back to image/png)
      const actualMimeMatch = bestBase64.match(/^data:(image\/[\w+.-]+);base64,/i);
      const effectiveMimeType = actualMimeMatch ? actualMimeMatch[1].toLowerCase() : targetMimeType;

      let bestSize = Math.round(((bestBase64.split(",")[1]?.length || bestBase64.length) * 3) / 4);
      const targetSize = activeSettings.maxSizeKB * 1024;

      if (bestSize > targetSize) {
        let minQ = 0.2;
        let maxQ = 0.9;
        for (let i = 0; i < 6; i++) {
          quality = (minQ + maxQ) / 2;
          const currentBase64 = canvas.toDataURL(effectiveMimeType, quality);
          const currentSize = Math.round(((currentBase64.split(",")[1]?.length || currentBase64.length) * 3) / 4);

          if (currentSize > targetSize) {
            maxQ = quality;
            bestBase64 = currentBase64;
            bestSize = currentSize;
          } else {
            minQ = quality;
            bestBase64 = currentBase64;
            bestSize = currentSize;
          }
        }
      }

      const optimizedSizeKB = Math.max(1, Math.round(bestSize / 1024));
      // If re-encoding didn't shrink AND dimensions didn't need resizing AND format already matches, keep original
      const wasResized = (img.naturalWidth || img.width) > activeSettings.maxWidth;
      if (!wasResized && optimizedSizeKB >= originalSizeKB && effectiveMimeType === originalMime) {
        resolve({
          base64: base64Data,
          mimeType: originalMime,
          originalSizeKB,
          optimizedSizeKB: originalSizeKB,
          wasOptimized: false,
        });
        return;
      }

      resolve({
        base64: bestBase64,
        mimeType: effectiveMimeType,
        originalSizeKB,
        optimizedSizeKB,
        wasOptimized: true,
      });
    };

    img.onerror = () => reject(new Error("Failed to load image. The file may be corrupt or an unsupported format."));
    img.src = base64Data;
  });
};

export const readFileAsDataURL = async (file: File): Promise<string> => {
  // Strategy 1: Read via file.arrayBuffer() immediately (more reliable on Android Chrome content:// URIs)
  try {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const base64 = btoa(binary);
    const mimeType = file.type || "image/jpeg";
    return `data:${mimeType};base64,${base64}`;
  } catch (abErr) {
    console.warn(`arrayBuffer read failed for ${file.name}, trying FileReader fallback:`, abErr);
  }

  // Strategy 2: Classic FileReader fallback
  try {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error || new Error("FileReader failed"));
      reader.readAsDataURL(file);
    });
  } catch (frErr) {
    console.warn(`FileReader failed for ${file.name}, trying ObjectURL canvas fallback:`, frErr);
  }

  // Strategy 3: ObjectURL + Image + Canvas fallback (handles some Android Photo Picker URIs)
  if (file.type.startsWith("image/") || !file.type) {
    try {
      return await new Promise<string>((resolve, reject) => {
        const objectUrl = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
          try {
            const canvas = document.createElement("canvas");
            canvas.width = img.naturalWidth || img.width;
            canvas.height = img.naturalHeight || img.height;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              URL.revokeObjectURL(objectUrl);
              reject(new Error("Canvas context unavailable"));
              return;
            }
            ctx.drawImage(img, 0, 0);
            const mimeType = file.type && file.type.startsWith("image/") ? file.type : "image/jpeg";
            const dataUrl = canvas.toDataURL(mimeType, 0.92);
            URL.revokeObjectURL(objectUrl);
            resolve(dataUrl);
          } catch (canvasErr) {
            URL.revokeObjectURL(objectUrl);
            reject(canvasErr);
          }
        };
        img.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          reject(new Error("Image object URL load failed"));
        };
        img.src = objectUrl;
      });
    } catch (canvasErr) {
      console.warn(`ObjectURL fallback failed for ${file.name}:`, canvasErr);
    }
  }

  throw new Error(
    `Could not read "${file.name}". If you selected a cloud photo or temporary file on mobile, please save it locally to your device and try again.`
  );
};

export const optimizeImage = async (
  file: File,
  settings?: ImageOptimizationSettings,
  preloadedBase64?: string,
  seoFileNameHint?: string
): Promise<OptimizedImageResult> => {
  // Read once upfront if not already preloaded
  const rawBase64 = preloadedBase64 || (await readFileAsDataURL(file));

  // Always auto-optimize uploaded images cleanly (resize if > maxWidth, compress & convert format)
  const activeSettings: ImageOptimizationSettings = {
    enabled: true,
    maxWidth: settings?.maxWidth && settings.maxWidth > 0 ? settings.maxWidth : 1400,
    maxSizeKB: settings?.maxSizeKB && settings.maxSizeKB > 0 ? settings.maxSizeKB : 450,
    format: settings?.format || "webp",
  };

  const { base64: bestBase64, mimeType, originalSizeKB, optimizedSizeKB, wasOptimized } =
    await optimizeBase64Image(rawBase64, activeSettings, true);

  try {
    const arr = bestBase64.split(",");
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }

    const extFromMime = mimeType.split("/")[1]?.replace("jpeg", "jpg") || activeSettings.format;
    const newFileName = slugifySeoFileName(seoFileNameHint || file.name, extFromMime);
    const optimizedFile = new File([u8arr], newFileName, { type: mimeType });
    return {
      file: optimizedFile,
      base64: bestBase64,
      mimeType,
      originalSizeKB: Math.max(originalSizeKB, Math.round(file.size / 1024)),
      optimizedSizeKB,
      wasOptimized,
    };
  } catch {
    throw new Error("Failed to process optimized image data.");
  }
};
