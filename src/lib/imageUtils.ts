import { ImageOptimizationSettings } from "../types";

export const optimizeBase64Image = async (
  base64Data: string,
  settings?: ImageOptimizationSettings
): Promise<{ base64: string; mimeType: string }> => {
  // Approximate size in bytes: 3/4 of string length
  const sizeKB = Math.round((base64Data.length * 3) / 4) / 1024;
  const isTooLarge = sizeKB > 800; // Safe threshold of 800KB

  if (!isTooLarge && (!settings || !settings.enabled)) {
    const mimeMatch = base64Data.match(/^data:(image\/\w+);base64,/);
    const mimeType = mimeMatch ? mimeMatch[1] : "image/png";
    return { base64: base64Data, mimeType };
  }

  const activeSettings: ImageOptimizationSettings = (settings && settings.enabled)
    ? settings
    : {
        enabled: true,
        maxWidth: 1400,
        maxSizeKB: 500,
        format: settings?.format || "webp",
      };

  return new Promise((resolve, reject) => {
    const img = new Image();

    img.onload = () => {
      const canvas = document.createElement("canvas");
      let width = img.width;
      let height = img.height;

      if (width > activeSettings.maxWidth) {
        height = Math.round((height * activeSettings.maxWidth) / width);
        width = activeSettings.maxWidth;
      }

      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Failed to get canvas context"));
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);

      const mimeType = `image/${activeSettings.format}`;
      
      let minQ = 0.1;
      let maxQ = 1.0;
      let quality = 0.8;
      let bestBase64 = canvas.toDataURL(mimeType, quality);
      let bestSize = Math.round((bestBase64.length * 3) / 4);
      const targetSize = activeSettings.maxSizeKB * 1024;

      if (bestSize > targetSize) {
        for (let i = 0; i < 5; i++) {
          quality = (minQ + maxQ) / 2;
          const currentBase64 = canvas.toDataURL(mimeType, quality);
          const currentSize = Math.round((currentBase64.length * 3) / 4);

          if (currentSize > targetSize) {
            maxQ = quality;
          } else {
            minQ = quality;
            bestBase64 = currentBase64;
            bestSize = currentSize;
          }
        }
      }

      resolve({ base64: bestBase64, mimeType });
    };

    img.onerror = () => reject(new Error("Failed to load image. The file may be corrupt or an unsupported format."));
    img.src = base64Data;
  });
};

export const optimizeImage = async (
  file: File,
  settings?: ImageOptimizationSettings
): Promise<{ file: File; base64: string }> => {
  // Determine if we need to optimize because the file is large, even if settings.enabled is false
  const sizeKB = file.size / 1024;
  const isTooLarge = sizeKB > 800; // Let's set a safe limit of 800KB for any image upload

  if (!isTooLarge && (!settings || !settings.enabled)) {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error("Failed to read file."));
    });
    return { file, base64 };
  }

  // If optimization is disabled but the image is too large, use fallback settings (max 1400 width, max 500KB size)
  const activeSettings: ImageOptimizationSettings = (settings && settings.enabled)
    ? settings
    : {
        enabled: true,
        maxWidth: 1400,
        maxSizeKB: 500,
        format: settings?.format || "webp",
      };

  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();

    reader.onload = (e) => {
       if (e.target?.result) {
         img.src = e.target.result as string;
       }
    };

    reader.onerror = () => reject(new Error("Failed to read image file."));

    img.onload = () => {
      const canvas = document.createElement("canvas");
      let width = img.width;
      let height = img.height;

      if (width > activeSettings.maxWidth) {
        height = Math.round((height * activeSettings.maxWidth) / width);
        width = activeSettings.maxWidth;
      }

      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Failed to get canvas context"));
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);

      const mimeType = `image/${activeSettings.format}`;
      
      // Binary search for quality to meet size constraint
      let minQ = 0.1;
      let maxQ = 1.0;
      let quality = 0.8;
      let bestBase64 = canvas.toDataURL(mimeType, quality);
      let bestSize = Math.round((bestBase64.length * 3) / 4); // Approximate size in bytes
      const targetSize = activeSettings.maxSizeKB * 1024;

      if (bestSize > targetSize) {
        for (let i = 0; i < 5; i++) { // 5 iterations is usually enough
          quality = (minQ + maxQ) / 2;
          const currentBase64 = canvas.toDataURL(mimeType, quality);
          const currentSize = Math.round((currentBase64.length * 3) / 4);

          if (currentSize > targetSize) {
            maxQ = quality;
          } else {
            minQ = quality;
            bestBase64 = currentBase64;
            bestSize = currentSize;
          }
        }
      }

      try {
        // Convert base64 to File
        const arr = bestBase64.split(",");
        const bstr = atob(arr[1]);
        let n = bstr.length;
        const u8arr = new Uint8Array(n);
        while (n--) {
          u8arr[n] = bstr.charCodeAt(n);
        }
        
        // Get original filename without extension
        const originalName = file.name.replace(/\.[^/.]+$/, "");
        const newFileName = `${originalName}.${activeSettings.format}`;
        
        const optimizedFile = new File([u8arr], newFileName, { type: mimeType });
        resolve({ file: optimizedFile, base64: bestBase64 });
      } catch (err) {
        reject(new Error("Failed to process optimized image data."));
      }
    };

    img.onerror = () => reject(new Error("Failed to load image for optimization."));

    reader.readAsDataURL(file);
  });
};
