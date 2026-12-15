import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type, ThinkingLevel } from "@google/genai";
import mammoth from "mammoth";
import WordExtractor from "word-extractor";
import dotenv from "dotenv";

dotenv.config();

let aiClient: GoogleGenAI | null = null;
function getAIClient(): GoogleGenAI {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not set in the environment.");
    }
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return aiClient;
}

const SYSTEM_INSTRUCTION = `You are a high-precision industrial OCR and glass cutting order data extractor.
Extract EVERY SINGLE ROW from the provided glass cutting orders, tables, invoices, or handwritten lists into a compact JSON array.

MANDATORY ACCURACY & COMPLETENESS RULES:
1. EXTRACT 100% OF ALL ROWS (NO SAMPLING):
   - Extract every row from top to bottom and left to right, even on dense sheets with 150-250+ rows or multiple side-by-side columns/tables.
   - Never summarize, never skip rows, never merge distinct rows.
   - Repeat carried-down section values (such as Glass Type, thickness, color, or Invoice Code written at the top of a column or indicated by ditto marks // or vertical lines) onto every applicable row.

2. FIELD DEFINITIONS:
   - invoiceCode: Invoice / order number (e.g., "رقم فاتورة", "Invoice #", "B061") applied to all rows on that sheet, or "".
   - itemCode: Row number, piece label, or window code (e.g., "1", "W1", "AP2"), or "".
   - width: Numeric width string ONLY without units (e.g., "120.5", "85").
   - height: Numeric height string ONLY without units (e.g., "210", "97.3").
   - quantity: Integer piece count (default to 1 if dimensions exist and quantity is blank).
   - glassType: Concise English glass specification (thickness + finish/color, e.g., "6mm Clear", "8mm Tempered", "Double Glazed", "Frosted").
   - notes: Processing instructions (e.g., "Polish edges", "Holes", "Bevel", "Tempered", "Notch"), or "".
   - extraNote: Customer name, room/location, or secondary remarks, or "".

3. ARABIC & HANDWRITING NUMERAL RULES:
   - Convert all Eastern Arabic digits (٠,١,٢,٣,٤,٥,٦,٧,٨,٩) and Persian digits (۰-۹) to Western digits (0-9).
   - Convert Arabic decimal commas or lower slashes ("،" or ",") between digits strictly to a standard decimal point ".".
   - Examples: "٢٣١،٧" -> "231.7", "٤٥،٥" -> "45.5", "١٩٩" -> "199".
   - Output concise values with zero extra filler text.`;

const USER_EXTRACTION_PROMPT =
  "Extract 100% of the glass cutting rows from this document as a JSON array matching the schema.";

const RESPONSE_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      invoiceCode: { type: Type.STRING },
      itemCode: { type: Type.STRING },
      width: { type: Type.STRING },
      height: { type: Type.STRING },
      quantity: { type: Type.NUMBER },
      glassType: { type: Type.STRING },
      notes: { type: Type.STRING },
      extraNote: { type: Type.STRING },
    },
    required: ["width", "height", "quantity", "glassType"],
  },
};

const ARABIC_DIGIT_MAP: Record<string, string> = {
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
  "۰": "0",
  "۱": "1",
  "۲": "2",
  "۳": "3",
  "۴": "4",
  "۵": "5",
  "۶": "6",
  "۷": "7",
  "۸": "8",
  "۹": "9",
};

function normalizeDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_DIGIT_MAP[ch] ?? ch);
}

function sanitizeDimension(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  let s = normalizeDigits(String(raw)).trim();
  // Convert Arabic comma or comma between digits to decimal point
  s = s.replace(/(\d)[،,](\d)/g, "$1.$2");
  // Strip common units (mm, cm, m, Arabic units)
  s = s.replace(/\s*(mm|cm|m|مم|سم)\b/gi, "").trim();
  // Remove stray surrounding punctuation
  s = s.replace(/^[^\d.-]+|[^\d.]+$/g, "").trim();
  return s;
}

function sanitizeExtractedItem(
  item: any,
  idx: number,
  sourceFileName?: string,
  documentNumber?: string
) {
  const width = sanitizeDimension(item?.width);
  const height = sanitizeDimension(item?.height);

  let qty = Number(normalizeDigits(String(item?.quantity ?? 1)).replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(qty) || qty <= 0) {
    qty = width || height ? 1 : 0;
  } else {
    qty = Math.round(qty);
  }

  return {
    id: item?.id || `item-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 7)}`,
    documentNumber: documentNumber ?? normalizeDigits(String(item?.documentNumber ?? "")).trim(),
    invoiceCode: normalizeDigits(String(item?.invoiceCode ?? "")).trim(),
    itemCode: normalizeDigits(String(item?.itemCode ?? "")).trim(),
    width,
    height,
    quantity: qty,
    glassType: String(item?.glassType ?? "").trim() || "Clear",
    notes: String(item?.notes ?? "").trim(),
    extraNote: String(item?.extraNote ?? "").trim(),
    sourceFile: sourceFileName || undefined,
  };
}

function repairAndParseItems(raw: string): { items: any[]; truncated: boolean } {
  if (!raw || typeof raw !== "string") return { items: [], truncated: false };

  const cleaned = raw.replace(/```json\s*|```/g, "").trim();

  try {
    const direct = JSON.parse(cleaned);
    if (Array.isArray(direct)) {
      return { items: direct, truncated: false };
    }
    if (direct && typeof direct === "object") {
      return { items: [direct], truncated: false };
    }
  } catch {
    // Fall through to truncation recovery
  }

  let idx = cleaned.lastIndexOf("}");
  while (idx !== -1) {
    const candidate = cleaned.slice(0, idx + 1).trim();
    const arrayCandidate = candidate.startsWith("[") ? `${candidate}]` : `[${candidate}]`;
    try {
      const parsed = JSON.parse(arrayCandidate);
      if (Array.isArray(parsed) && parsed.length > 0) {
        console.warn(`[Extraction] Recovered ${parsed.length} items from truncated JSON payload.`);
        return { items: parsed, truncated: true };
      }
    } catch {
      // Keep scanning backwards
    }
    idx = cleaned.lastIndexOf("}", idx - 1);
  }

  if (cleaned.startsWith("{")) {
    let objIdx = cleaned.lastIndexOf("}");
    while (objIdx !== -1) {
      try {
        const parsedObj = JSON.parse(cleaned.slice(0, objIdx + 1));
        if (parsedObj && typeof parsedObj === "object") {
          return { items: [parsedObj], truncated: true };
        }
      } catch {
        // Continue backwards
      }
      objIdx = cleaned.lastIndexOf("}", objIdx - 1);
    }
  }

  throw new Error(
    "Unable to parse extracted glass data. The document output was corrupted or incomplete."
  );
}

interface EngineCandidate {
  id: string;
  name: string;
  thinkingLevel?: ThinkingLevel;
}

const ENGINE_FRIENDLY_NAMES: Record<string, string> = {
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-3.6-flash": "Gemini 3.6 Flash",
  "gemini-3.5-flash": "Gemini 3.5 Flash",
  "gemini-3.5-flash-lite": "Gemini 3.5 Flash Lite",
  "gemini-3.1-flash-lite": "Gemini 3.1 Flash Lite",
};

export const ACTIVE_ENGINES = [
  {
    id: "balanced",
    model: "gemini-4-hydrogen",
    name: "Balanced (Auto Flash)",
    description: "Fast Gemini 4 & 3.6 Flash vision with instant automatic failover.",
  },
  {
    id: "fast",
    model: "gemini-3.5-flash-lite",
    name: "Speed (Flash Lite)",
    description: "Lowest-latency extraction for crisp printed tables and invoices.",
  },
  {
    id: "precision",
    model: "gemini-4-hydrogen",
    name: "Precision (Deep Vision)",
    description: "Higher reasoning accuracy for messy Arabic handwriting and dense sheets.",
  },
];

// Short-lived cooldown tracker so stalled models are bypassed briefly without locking out healthy ones
const engineCooldowns = new Map<string, number>();

function isModelReady(modelId: string): boolean {
  const until = engineCooldowns.get(modelId);
  if (!until) return true;
  if (Date.now() >= until) {
    engineCooldowns.delete(modelId);
    return true;
  }
  return false;
}

function recordCooldown(modelId: string, durationMs: number) {
  engineCooldowns.set(modelId, Date.now() + durationMs);
  console.log(`[Engine Router] Soft cooldown set for ${modelId} (${Math.round(durationMs / 1000)}s)`);
}

function clearCooldown(modelId: string) {
  engineCooldowns.delete(modelId);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s (503 UNAVAILABLE)`));
    }, timeoutMs);

    promise.then(
      (val) => {
        if (timer) clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isRetryableError(err: any): boolean {
  const status = Number(err?.status || err?.code || 0);
  if ([429, 500, 502, 503, 504].includes(status)) return true;
  const msg = (err?.message || String(err)).toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("resource_exhausted") ||
    msg.includes("429") ||
    msg.includes("timed out") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("fetch failed")
  );
}

function isHardAuthOrNotFoundError(err: any): boolean {
  const status = Number(err?.status || err?.code || 0);
  if ([400, 401, 403, 404].includes(status)) return true;
  const msg = (err?.message || String(err)).toLowerCase();
  return (
    msg.includes("api_key_invalid") ||
    msg.includes("permission_denied") ||
    msg.includes("not_found") ||
    msg.includes("404") ||
    msg.includes("403")
  );
}

function getCandidateQueue(modeOrModel: string): EngineCandidate[] {
  if (modeOrModel === "fast" || modeOrModel === "gemini-3.1-flash-lite") {
    return [
      { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite" },
      { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite" },
      { id: "gemini-3.6-flash", name: "Gemini 3.6 Flash" },
      { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash" },
      {
        id: "gemini-4-hydrogen",
        name: "Gemini 4 Hydrogen",
        thinkingLevel: ThinkingLevel.LOW,
      },
    ];
  }

  if (modeOrModel === "precision") {
    return [
      {
        id: "gemini-4-hydrogen",
        name: "Gemini 4 Hydrogen (Precision)",
        thinkingLevel: ThinkingLevel.MEDIUM,
      },
      { id: "gemini-3.6-flash", name: "Gemini 3.6 Flash" },
      { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash" },
      { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite" },
      { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite" },
    ];
  }

  // Default: "balanced" or "auto"
  return [
    {
      id: "gemini-4-hydrogen",
      name: "Gemini 4 Hydrogen",
      thinkingLevel: ThinkingLevel.LOW,
    },
    { id: "gemini-3.6-flash", name: "Gemini 3.6 Flash" },
    { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash" },
    { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite" },
    { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite" },
  ];
}

interface IncomingUploadFile {
  name?: string;
  mimeType: string;
  data: string;
}

const wordExtractor = new WordExtractor();

function isWordDocument(file: IncomingUploadFile, buffer?: Buffer): boolean {
  const lowerName = (file.name || "").toLowerCase();
  const mime = (file.mimeType || "").toLowerCase();

  if (
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    mime === "application/msword" ||
    mime.includes("wordprocessingml") ||
    mime.includes("ms-word") ||
    lowerName.endsWith(".docx") ||
    lowerName.endsWith(".doc")
  ) {
    return true;
  }

  if (buffer && buffer.length >= 4) {
    // Legacy OLE2 .doc signature
    const isOle2 =
      buffer[0] === 0xd0 &&
      buffer[1] === 0xcf &&
      buffer[2] === 0x11 &&
      buffer[3] === 0xe0;
    if (isOle2) return true;
  }

  return false;
}

function isZipBuffer(buffer: Buffer): boolean {
  return buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}

async function prepareGeminiPartsForFile(file: IncomingUploadFile): Promise<any[]> {
  const mime = (file.mimeType || "").toLowerCase();
  const isImageOrPdf = mime.startsWith("image/") || mime === "application/pdf";

  if (isImageOrPdf && !isWordDocument(file)) {
    return [
      {
        inlineData: {
          mimeType: file.mimeType,
          data: file.data,
        },
      },
    ];
  }

  const buffer = Buffer.from(file.data, "base64");

  if (!isWordDocument(file, buffer)) {
    return [
      {
        inlineData: {
          mimeType: file.mimeType || "application/octet-stream",
          data: file.data,
        },
      },
    ];
  }

  const parts: any[] = [];
  const sections: string[] = [];
  const lowerName = (file.name || "").toLowerCase();
  const treatAsDocx =
    isZipBuffer(buffer) ||
    lowerName.endsWith(".docx") ||
    mime.includes("wordprocessingml");

  if (treatAsDocx) {
    const embeddedImages: { mimeType: string; data: string }[] = [];
    let imageCounter = 0;

    try {
      const htmlResult = await mammoth.convertToHtml(
        { buffer },
        {
          convertImage: mammoth.images.imgElement(async (image) => {
            const contentType = (image.contentType || "").toLowerCase();
            const normalizedMime =
              contentType === "image/jpg" ? "image/jpeg" : contentType;
            const supported =
              normalizedMime === "image/png" ||
              normalizedMime === "image/jpeg" ||
              normalizedMime === "image/webp";

            imageCounter++;
            if (supported && embeddedImages.length < 8) {
              const base64 = await image.read("base64");
              embeddedImages.push({
                mimeType: normalizedMime,
                data: base64,
              });
            }
            return { src: `embedded-image-${imageCounter}` };
          }),
        }
      );

      const cleanedHtml = (htmlResult.value || "")
        .replace(/<img[^>]*>/gi, " [Embedded Image] ")
        .replace(/\s+/g, " ")
        .trim();

      if (cleanedHtml) {
        sections.push(`=== WORD DOCUMENT CONTENT (HTML TABLES & TEXT) ===\n${cleanedHtml}`);
      }
    } catch (docxErr) {
      console.warn("[Word Parser] mammoth parse fallback triggered:", docxErr);
    }

    // Also pull headers, footers, and textboxes (where invoice numbers often live)
    try {
      const doc = await wordExtractor.extract(buffer);
      const headers = doc.getHeaders({ includeFooters: false })?.trim();
      const footers = doc.getFooters()?.trim();
      const textboxes = doc.getTextboxes?.({ includeHeadersAndFooters: true })?.trim();

      if (headers) sections.unshift(`=== DOCUMENT HEADER ===\n${headers}`);
      if (textboxes) sections.push(`=== DOCUMENT TEXTBOXES ===\n${textboxes}`);
      if (footers) sections.push(`=== DOCUMENT FOOTER ===\n${footers}`);

      if (sections.length === 0) {
        const fallbackBody = doc.getBody()?.trim();
        if (fallbackBody) {
          sections.push(`=== WORD DOCUMENT BODY ===\n${fallbackBody}`);
        }
      }
    } catch {
      // Optional supplemental header/textbox extraction
    }

    for (const img of embeddedImages) {
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.data,
        },
      });
    }
  } else {
    // Legacy binary Microsoft Word (.doc)
    try {
      const doc = await wordExtractor.extract(buffer);
      const headers = doc.getHeaders({ includeFooters: false })?.trim();
      const body = doc.getBody()?.trim();
      const textboxes = doc.getTextboxes?.({ includeHeadersAndFooters: true })?.trim();
      const footers = doc.getFooters()?.trim();

      if (headers) sections.push(`=== DOCUMENT HEADER ===\n${headers}`);
      if (body) sections.push(`=== DOCUMENT BODY ===\n${body}`);
      if (textboxes) sections.push(`=== DOCUMENT TEXTBOXES ===\n${textboxes}`);
      if (footers) sections.push(`=== DOCUMENT FOOTER ===\n${footers}`);
    } catch (docErr: any) {
      throw new Error(
        `Could not read Word file "${file.name || "document.doc"}". Try saving it as .docx or PDF and uploading again.`
      );
    }
  }

  if (sections.length > 0) {
    parts.push({
      text: `Source Word File: ${file.name || "document"}\n\n${sections.join("\n\n")}`,
    });
  }

  if (parts.length === 0) {
    throw new Error(
      `No readable tables, text, or images were found inside "${file.name || "the Word document"}".`
    );
  }

  return parts;
}

async function executeGeminiCall(
  ai: GoogleGenAI,
  documentParts: any[],
  candidate: EngineCandidate,
  promptText: string
) {
  const isGemini4 = candidate.id.startsWith("gemini-4-");

  const config: Record<string, any> = {
    systemInstruction: SYSTEM_INSTRUCTION,
    responseMimeType: "application/json",
    responseSchema: RESPONSE_SCHEMA,
  };

  if (isGemini4) {
    // Gemini 4 models do not accept deprecated sampling parameters (temperature, topP, topK)
    // and manage response + reasoning tokens best via thinkingLevel without artificial caps.
    if (candidate.thinkingLevel) {
      config.thinkingConfig = { thinkingLevel: candidate.thinkingLevel };
    }
  } else {
    config.temperature = 0.1;
    config.maxOutputTokens = 65536;
  }

  const isLite = candidate.id.includes("lite");
  const timeoutMs = isLite ? 25_000 : isGemini4 ? 85_000 : 65_000;

  return await withTimeout(
    ai.models.generateContent({
      model: candidate.id,
      contents: {
        parts: [...documentParts, { text: promptText }],
      },
      config,
    }),
    timeoutMs,
    candidate.name
  );
}

async function extractSingleFileWithFallback(
  ai: GoogleGenAI,
  file: IncomingUploadFile,
  requestedMode: string
): Promise<{
  items: any[];
  usedModel: string;
  usedModelName: string;
  wasAutoFallback: boolean;
  warnings: string[];
}> {
  const documentParts = await prepareGeminiPartsForFile(file);
  const baseQueue = getCandidateQueue(requestedMode);
  const warnings: string[] = [];
  let lastError: any = null;

  // Up to 2 full failover rounds across the 5-model Flash pool with backoff
  const maxRounds = 2;
  const roundBackoffMs = [0, 1800];

  for (let round = 0; round < maxRounds; round++) {
    if (round > 0) {
      const jitter = Math.floor(Math.random() * 500);
      await sleep(roundBackoffMs[round] + jitter);
    }

    // On round 0, prioritize models not currently in cooldown; on round 1 try every candidate
    const readyCandidates =
      round === 0 ? baseQueue.filter((c) => isModelReady(c.id)) : baseQueue;
    const candidatesThisRound = readyCandidates.length > 0 ? readyCandidates : baseQueue;

    for (let i = 0; i < candidatesThisRound.length; i++) {
      const candidate = candidatesThisRound[i];
      const isFallback = candidate.id !== baseQueue[0].id;

      try {
        const response = await executeGeminiCall(
          ai,
          documentParts,
          candidate,
          USER_EXTRACTION_PROMPT
        );
        clearCooldown(candidate.id);

        const text = response?.text;
        if (!text) {
          return {
            items: [],
            usedModel: candidate.id,
            usedModelName: candidate.name,
            wasAutoFallback: isFallback,
            warnings,
          };
        }

        let { items, truncated } = repairAndParseItems(text);

        // Automatic continuation pass for very large sheets (180+ rows)
        if (truncated && items.length > 0) {
          const lastFew = items.slice(-3);
          try {
            const contPrompt = `You already extracted the first ${items.length} rows ending with:\n${JSON.stringify(
              lastFew
            )}\nExtract ONLY the REMAINING rows that appear AFTER those items until the end of the document. Do not repeat earlier rows.`;
            const contResponse = await executeGeminiCall(
              ai,
              documentParts,
              candidate,
              contPrompt
            );
            if (contResponse?.text) {
              const contParsed = repairAndParseItems(contResponse.text);
              if (contParsed.items.length > 0) {
                items = [...items, ...contParsed.items];
                truncated = contParsed.truncated;
              }
            }
          } catch (contErr) {
            console.warn("[Extraction] Continuation pass skipped:", contErr);
          }
        }

        if (truncated) {
          warnings.push(
            "One sheet was unusually large; all recoverable rows were extracted. Verify the final rows."
          );
        }

        return {
          items,
          usedModel: candidate.id,
          usedModelName: candidate.name,
          wasAutoFallback: isFallback,
          warnings,
        };
      } catch (err: any) {
        lastError = err;
        const errMsg = err?.message || String(err);
        console.warn(
          `[Extraction] Round ${round + 1} ${candidate.id} failed:`,
          errMsg.slice(0, 220)
        );

        if (isHardAuthOrNotFoundError(err)) {
          recordCooldown(candidate.id, 10 * 60 * 1000);
          continue;
        }

        const isQuota =
          errMsg.includes("429") ||
          errMsg.includes("RESOURCE_EXHAUSTED") ||
          errMsg.includes("Quota exceeded");

        if (isQuota) {
          recordCooldown(candidate.id, 10 * 60 * 1000);
        } else if (isRetryableError(err)) {
          // Put the overloaded model on a 2-minute cooldown so subsequent sheets skip straight to a healthy model
          recordCooldown(candidate.id, 2 * 60 * 1000);
        } else {
          continue;
        }
      }
    }

    if (lastError && !isRetryableError(lastError)) {
      break;
    }
  }

  throw lastError || new Error("All extraction engines failed.");
}

// Run async tasks with bounded concurrency while keeping original ordering
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current], current);
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ extended: true, limit: "50mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/api/engines", (_req, res) => {
    res.json({
      engines: ACTIVE_ENGINES,
      default: "balanced",
    });
  });

  app.get("/api/best-engine", (req, res) => {
    if (req.query.fresh === "true") {
      engineCooldowns.clear();
    }
    const primary = isModelReady("gemini-4-hydrogen")
      ? "gemini-4-hydrogen"
      : "gemini-3.1-flash-lite";
    res.json({
      success: true,
      bestEngine: primary,
      bestEngineName: ENGINE_FRIENDLY_NAMES[primary] || primary,
      status: "ready",
    });
  });

  app.post("/api/extract", async (req, res) => {
    const startTime = Date.now();
    try {
      const { files, mode, model, startDocumentNumber } = req.body;
      const requestedMode = mode || model || "balanced";
      const parsedStartDoc = Number(startDocumentNumber);
      const baseDocumentNumber =
        Number.isInteger(parsedStartDoc) && parsedStartDoc >= 1 ? parsedStartDoc : 1;

      if (!files || !Array.isArray(files) || files.length === 0) {
        return res.json({
          success: false,
          error: "No files provided for extraction.",
        });
      }

      const ai = getAIClient();

      // Process up to 2 files concurrently to balance speed without triggering API burst spikes
      const perFileResults = await mapWithConcurrency(
        files,
        2,
        async (file: { name?: string; mimeType: string; data: string }) => {
          const result = await extractSingleFileWithFallback(ai, file, requestedMode);
          return {
            ...result,
            sourceFile: file.name,
          };
        }
      );

      const allItems: any[] = [];
      const warnings: string[] = [];
      let finalUsedModel = "gemini-4-hydrogen";
      let finalUsedModelName = "Gemini 4 Hydrogen";
      let wasAutoFallback = false;

      let globalIdx = 0;
      for (let fileIdx = 0; fileIdx < perFileResults.length; fileIdx++) {
        const fileResult = perFileResults[fileIdx];
        const docNumber = `Document ${baseDocumentNumber + fileIdx}`;

        finalUsedModel = fileResult.usedModel;
        finalUsedModelName = fileResult.usedModelName;
        if (fileResult.wasAutoFallback) wasAutoFallback = true;

        for (const w of fileResult.warnings) {
          if (!warnings.includes(w)) warnings.push(w);
        }

        for (const rawItem of fileResult.items) {
          allItems.push(
            sanitizeExtractedItem(rawItem, globalIdx++, fileResult.sourceFile, docNumber)
          );
        }
      }

      return res.json({
        success: true,
        items: allItems,
        usedModel: finalUsedModel,
        usedModelName: finalUsedModelName,
        wasAutoSelected: wasAutoFallback,
        elapsedMs: Date.now() - startTime,
        warning: warnings.length > 0 ? warnings.join(" ") : undefined,
      });
    } catch (error: any) {
      console.error("Extraction API error:", error);
      let message =
        error?.message || "Failed to extract glass cutting data from documents.";

      if (
        message.includes("503") ||
        message.includes("high demand") ||
        message.includes("UNAVAILABLE") ||
        message.includes("timed out")
      ) {
        message =
          "Google AI is temporarily overloaded right now after automatic retries. Please click Extract Cutting List again in a few seconds.";
      } else if (message.includes("429") || message.includes("RESOURCE_EXHAUSTED")) {
        message =
          "API rate limit reached. Wait a moment or check your API key tier in Settings > Secrets.";
      } else if (message.includes("403") || message.includes("API_KEY_INVALID")) {
        message =
          "API key permission error. Please verify your API key in Settings > Secrets.";
      }

      return res.json({
        success: false,
        error: message,
      });
    }
  });

  // Vite middleware setup
  if (process.env.NODE_ENV !== "production") {
    // Serve a valid Web App Manifest and Service Worker in development so Chrome & Brave
    // recognize the app as a full installable PWA even when Vite HMR WebSockets are disabled.
    app.get("/manifest.json", (_req, res) => {
      res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(process.cwd(), "public", "manifest.json"));
    });

    app.get("/sw.js", (_req, res) => {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Service-Worker-Allowed", "/");
      res.send(`const CACHE_NAME = 'glasscut-pwa-v1';
const APP_SHELL = [
  '/',
  '/manifest.json',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('glasscut-pwa-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/node_modules/') ||
    url.pathname === '/sw.js'
  ) {
    return;
  }

  const isSameOrigin = url.origin === self.location.origin;
  const isGoogleFonts =
    url.origin === 'https://fonts.googleapis.com' ||
    url.origin === 'https://fonts.gstatic.com';

  if (!isSameOrigin && !isGoogleFonts) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy));
          }
          return response;
        })
        .catch(() => caches.match('/') || caches.match(request))
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && (response.ok || response.type === 'opaque')) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
`);
    });

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      plugins: [
        {
          name: "disable-vite-client-ws",
          enforce: "post",
          transform(code, id) {
            if (id.includes("vite/dist/client/client.mjs") || id.includes("@vite/client")) {
              return {
                code: code
                  .replace(
                    "transport.connect(createHMRHandler(handleMessage));",
                    "/* HMR WebSocket connection disabled when ws: false */"
                  )
                  .replace(
                    'throw new Error("send was called before connect");',
                    "return;"
                  )
                  .replace(
                    'throw new Error("invoke was called before connect");',
                    "return;"
                  ),
                map: null,
              };
            }
          },
        },
      ],
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(
      express.static(distPath, {
        setHeaders(res, filePath) {
          if (filePath.endsWith(`${path.sep}sw.js`) || filePath.endsWith("/sw.js")) {
            res.setHeader("Content-Type", "application/javascript; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
            res.setHeader("Service-Worker-Allowed", "/");
          } else if (
            filePath.endsWith(`${path.sep}manifest.json`) ||
            filePath.endsWith("/manifest.json")
          ) {
            res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
          }
        },
      })
    );
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
});
