export interface GlassItem {
  id: string;
  documentNumber?: string;
  invoiceCode?: string;
  itemCode?: string;
  width: number | string;
  height: number | string;
  quantity: number;
  glassType: string;
  notes?: string;
  extraNote?: string;
  sourceFile?: string;
}

export type ExtractionMode = "fast" | "balanced" | "precision";

export interface ModeOption {
  id: ExtractionMode;
  label: string;
  engineLabel: string;
  description: string;
}

export const EXTRACTION_MODES: ModeOption[] = [
  {
    id: "fast",
    label: "Speed",
    engineLabel: "Gemini 3.1 Flash Lite",
    description: "Sub-2s extraction for clean printed tables, PDFs, and standard cutting sheets.",
  },
  {
    id: "balanced",
    label: "Balanced",
    engineLabel: "Gemini 4 Hydrogen",
    description: "Fast Gemini 4 vision with low-latency reasoning and automatic failover.",
  },
  {
    id: "precision",
    label: "Precision",
    engineLabel: "Gemini 4 Hydrogen Deep",
    description: "Deeper visual reasoning for messy Arabic handwriting, skewed photos, and 150+ row sheets.",
  },
];

export interface ExtractionResult {
  items: GlassItem[];
  usedModel?: string;
  usedModelName?: string;
  wasAutoSelected?: boolean;
  elapsedMs?: number;
  warning?: string;
}

export interface RowValidation {
  widthInvalid: boolean;
  heightInvalid: boolean;
  qtyInvalid: boolean;
  hasIssue: boolean;
  reasons: string[];
}

export function parseNumericValue(val: string | number | undefined): number {
  if (val === undefined || val === null) return NaN;
  const cleaned = String(val).trim();
  if (!cleaned) return NaN;
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return NaN;
  return parseFloat(cleaned);
}

export function validateGlassItem(item: GlassItem): RowValidation {
  const w = parseNumericValue(item.width);
  const h = parseNumericValue(item.height);
  const qty = Number(item.quantity);

  const widthInvalid = !Number.isFinite(w) || w <= 0;
  const heightInvalid = !Number.isFinite(h) || h <= 0;
  const qtyInvalid = !Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty);

  const reasons: string[] = [];
  if (widthInvalid) reasons.push("Check width");
  if (heightInvalid) reasons.push("Check height");
  if (qtyInvalid) reasons.push("Check qty");

  return {
    widthInvalid,
    heightInvalid,
    qtyInvalid,
    hasIssue: widthInvalid || heightInvalid || qtyInvalid,
    reasons,
  };
}

export async function extractGlassData(
  files: { name?: string; mimeType: string; data: string }[],
  mode: ExtractionMode = "balanced",
  startDocumentNumber: number = 1
): Promise<ExtractionResult> {
  let response: Response | null = null;
  let lastNetworkError: any = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const targetMode = attempt === 0 ? mode : "balanced";
      response = await fetch("/api/extract", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          files,
          mode: targetMode,
          startDocumentNumber,
        }),
      });
      break;
    } catch (netErr: any) {
      lastNetworkError = netErr;
      await new Promise((r) => setTimeout(r, 1200));
    }
  }

  if (!response) {
    throw new Error(
      lastNetworkError?.message && !lastNetworkError.message.includes("Failed to fetch")
        ? lastNetworkError.message
        : "Connection to the extraction server was interrupted. Please click Extract Cutting List again."
    );
  }

  const rawText = await response.text();
  let data: any;
  try {
    data = JSON.parse(rawText);
  } catch {
    if (!response.ok) {
      throw new Error(
        `Extraction service temporarily unavailable (${response.status}). Please retry in a moment.`
      );
    }
    throw new Error("Received an incomplete response from the server. Please try again.");
  }

  if (!response.ok || data.success === false) {
    throw new Error(data.error || "Failed to extract glass cutting data.");
  }

  return {
    items: data.items || [],
    usedModel: data.usedModel,
    usedModelName: data.usedModelName,
    wasAutoSelected: data.wasAutoSelected,
    elapsedMs: data.elapsedMs,
    warning: data.warning,
  };
}
