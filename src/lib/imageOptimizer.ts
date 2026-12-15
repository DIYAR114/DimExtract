export interface PreparedUploadFile {
  name: string;
  mimeType: string;
  data: string;
  originalSize: number;
  optimizedSize: number;
  previewUrl?: string;
}

const MAX_IMAGE_DIMENSION = 2048;
const JPEG_QUALITY = 0.88;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(`Failed to read file: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode image for optimization."));
    img.src = src;
  });
}

function inferDocumentMimeType(file: File): string {
  if (file.type) return file.type;
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".doc")) {
    return "application/msword";
  }
  if (lower.endsWith(".pdf")) {
    return "application/pdf";
  }
  return "application/octet-stream";
}

/**
 * Compresses and caps oversized camera photos at 2048px max dimension before upload.
 * Keeps handwriting sharp while reducing upload payloads by up to 80% for faster OCR.
 * PDF and Word (.doc/.docx) documents pass through untouched.
 */
export async function prepareFileForExtraction(file: File): Promise<PreparedUploadFile> {
  const isRasterImage =
    file.type.startsWith("image/") &&
    !file.type.includes("svg") &&
    !file.type.includes("gif");

  const dataUrl = await readFileAsDataUrl(file);

  if (!isRasterImage) {
    const base64 = dataUrl.split(",")[1] || "";
    return {
      name: file.name,
      mimeType: inferDocumentMimeType(file),
      data: base64,
      originalSize: file.size,
      optimizedSize: file.size,
    };
  }

  try {
    const img = await loadImage(dataUrl);
    const maxSide = Math.max(img.naturalWidth, img.naturalHeight);

    // If image is already compact (< 500 KB and <= 2048px), keep original pixels untouched
    if (maxSide <= MAX_IMAGE_DIMENSION && file.size <= 500 * 1024) {
      const base64 = dataUrl.split(",")[1] || "";
      return {
        name: file.name,
        mimeType: file.type,
        data: base64,
        originalSize: file.size,
        optimizedSize: file.size,
        previewUrl: dataUrl,
      };
    }

    const scale = maxSide > MAX_IMAGE_DIMENSION ? MAX_IMAGE_DIMENSION / maxSide : 1;
    const targetWidth = Math.max(1, Math.round(img.naturalWidth * scale));
    const targetHeight = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      const base64 = dataUrl.split(",")[1] || "";
      return {
        name: file.name,
        mimeType: file.type,
        data: base64,
        originalSize: file.size,
        optimizedSize: file.size,
        previewUrl: dataUrl,
      };
    }

    // White background so transparent PNGs stay high-contrast for OCR
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const optimizedDataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
    const optimizedBase64 = optimizedDataUrl.split(",")[1] || "";
    const estimatedBytes = Math.round((optimizedBase64.length * 3) / 4);

    // Only use optimized output if it actually reduced size or resized dimensions
    if (estimatedBytes < file.size || scale < 1) {
      return {
        name: file.name,
        mimeType: "image/jpeg",
        data: optimizedBase64,
        originalSize: file.size,
        optimizedSize: estimatedBytes,
        previewUrl: optimizedDataUrl,
      };
    }

    const originalBase64 = dataUrl.split(",")[1] || "";
    return {
      name: file.name,
      mimeType: file.type,
      data: originalBase64,
      originalSize: file.size,
      optimizedSize: file.size,
      previewUrl: dataUrl,
    };
  } catch {
    const base64 = dataUrl.split(",")[1] || "";
    return {
      name: file.name,
      mimeType: file.type,
      data: base64,
      originalSize: file.size,
      optimizedSize: file.size,
      previewUrl: dataUrl,
    };
  }
}
