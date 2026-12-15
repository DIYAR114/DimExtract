/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback } from "react";
import { FileUpload, FileList } from "@/components/FileUpload";
import { DataGrid, DimensionUnit, exportItemsToCsv } from "@/components/DataGrid";
import { PWAInstallButton } from "@/components/PWAInstallButton";
import {
  extractGlassData,
  GlassItem,
  ExtractionMode,
  EXTRACTION_MODES,
} from "@/lib/gemini";
import { prepareFileForExtraction } from "@/lib/imageOptimizer";
import { playSuccessSound } from "@/lib/audio";
import {
  Loader2,
  Download,
  AlertCircle,
  ZoomIn,
  ZoomOut,
  X,
  Image as ImageIcon,
  ArrowRight,
} from "lucide-react";

const STORAGE_ITEMS_KEY = "glasscut_items_v2";
const STORAGE_UNIT_KEY = "glasscut_unit_v2";

interface ReferenceSheet {
  id: string;
  documentNumber: number;
  name: string;
  previewUrl: string;
  extractedAt: string;
}

export default function App() {
  const [files, setFiles] = useState<File[]>([]);
  const [data, setData] = useState<GlassItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_ITEMS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.map((item: GlassItem) => {
            const rawDoc = String(item?.documentNumber ?? "").trim();
            if (/^\d+$/.test(rawDoc)) {
              return { ...item, documentNumber: `Document ${rawDoc}` };
            }
            return item;
          });
        }
      }
    } catch {
      // Ignore storage errors
    }
    return [];
  });
  const [unit, setUnit] = useState<DimensionUnit>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_UNIT_KEY);
      if (saved === "mm" || saved === "cm") return saved;
    } catch {
      // Ignore storage errors
    }
    return "cm";
  });

  const [mode, setMode] = useState<ExtractionMode>("balanced");
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStep, setProcessingStep] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [lastRunSummary, setLastRunSummary] = useState<{
    rowsAdded: number;
    engineName: string;
    elapsedSeconds: string;
    savedPercent: number;
  } | null>(null);

  const [referenceSheets, setReferenceSheets] = useState<ReferenceSheet[]>([]);
  const [activeSheet, setActiveSheet] = useState<ReferenceSheet | null>(null);
  const [isZoomed, setIsZoomed] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );

  // Persist rows & unit automatically so page refresh never loses work
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_ITEMS_KEY, JSON.stringify(data));
    } catch {
      // Ignore quota errors
    }
  }, [data]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_UNIT_KEY, unit);
    } catch {
      // Ignore storage errors
    }
  }, [unit]);

  // Network listeners + background keep-alive health ping
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const keepAliveInterval = setInterval(() => {
      fetch("/api/health").catch(() => {});
    }, 4 * 60 * 1000);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(keepAliveInterval);
    };
  }, []);

  // Close reference lightbox on Escape
  useEffect(() => {
    if (!activeSheet) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveSheet(null);
        setIsZoomed(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSheet]);

  const handleFilesSelected = useCallback((newFiles: File[]) => {
    setFiles((prev) => [...prev, ...newFiles]);
    setError(null);
    setWarning(null);
  }, []);

  const handleRemoveFile = useCallback((index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const nextDocumentNumber = React.useMemo(() => {
    let maxDoc = 0;
    for (const item of data) {
      const match = String(item.documentNumber || "").match(/(\d+)/);
      const parsed = match ? parseInt(match[1], 10) : NaN;
      if (Number.isFinite(parsed) && parsed > maxDoc) {
        maxDoc = parsed;
      }
    }
    return maxDoc + 1;
  }, [data]);

  const handleProcess = async () => {
    if (files.length === 0 || isProcessing) return;

    setIsProcessing(true);
    setError(null);
    setWarning(null);
    const startedAt = performance.now();
    const batchStartDocNumber = nextDocumentNumber;
    const queuedFiles = [...files];

    try {
      setProcessingStep(
        queuedFiles.length === 1
          ? "Preparing document for extraction..."
          : `Preparing ${queuedFiles.length} files for batch extraction...`
      );

      const prepared = await Promise.all(queuedFiles.map(prepareFileForExtraction));

      const totalOriginal = prepared.reduce((acc, f) => acc + f.originalSize, 0);
      const totalOptimized = prepared.reduce((acc, f) => acc + f.optimizedSize, 0);
      const savedPercent =
        totalOriginal > 0
          ? Math.max(0, Math.round((1 - totalOptimized / totalOriginal) * 100))
          : 0;

      const selectedModeMeta = EXTRACTION_MODES.find((m) => m.id === mode);
      const engineLabel = selectedModeMeta?.engineLabel || "Gemini 4 Hydrogen";

      type FileOutcome = {
        index: number;
        docNumber: number;
        file: File;
        prepared: (typeof prepared)[number];
        result?: Awaited<ReturnType<typeof extractGlassData>>;
        error?: string;
      };

      const outcomes = new Array<FileOutcome>(queuedFiles.length);
      let completedCount = 0;
      let nextIdx = 0;

      setProcessingStep(
        queuedFiles.length === 1
          ? `Extracting Document ${batchStartDocNumber} with ${engineLabel}...`
          : `Extracting 0 of ${queuedFiles.length} documents with ${engineLabel}...`
      );

      const runWorker = async () => {
        while (nextIdx < queuedFiles.length) {
          const idx = nextIdx++;
          const docNumber = batchStartDocNumber + idx;
          const prep = prepared[idx];
          try {
            const result = await extractGlassData(
              [
                {
                  name: prep.name,
                  mimeType: prep.mimeType,
                  data: prep.data,
                },
              ],
              mode,
              docNumber
            );
            outcomes[idx] = {
              index: idx,
              docNumber,
              file: queuedFiles[idx],
              prepared: prep,
              result,
            };
          } catch (fileErr: any) {
            outcomes[idx] = {
              index: idx,
              docNumber,
              file: queuedFiles[idx],
              prepared: prep,
              error: fileErr?.message || "Failed to extract document.",
            };
          } finally {
            completedCount++;
            if (queuedFiles.length > 1) {
              setProcessingStep(
                `Extracted ${completedCount} of ${queuedFiles.length} documents...`
              );
            }
          }
        }
      };

      const concurrency = Math.min(2, queuedFiles.length);
      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));

      const succeededItems: GlassItem[] = [];
      const newSheets: ReferenceSheet[] = [];
      const failedFiles: File[] = [];
      const batchWarnings: string[] = [];
      let lastModelName = engineLabel;
      let firstErrorMessage: string | null = null;

      for (const outcome of outcomes) {
        if (outcome.result) {
          succeededItems.push(...outcome.result.items);
          if (outcome.result.usedModelName) {
            lastModelName = outcome.result.usedModelName;
          }
          if (outcome.result.warning && !batchWarnings.includes(outcome.result.warning)) {
            batchWarnings.push(outcome.result.warning);
          }
          if (outcome.prepared.previewUrl) {
            newSheets.push({
              id: `sheet-${Date.now()}-${outcome.index}`,
              documentNumber: outcome.docNumber,
              name: outcome.prepared.name,
              previewUrl: outcome.prepared.previewUrl,
              extractedAt: new Date().toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              }),
            });
          }
        } else {
          failedFiles.push(outcome.file);
          if (!firstErrorMessage && outcome.error) {
            firstErrorMessage = outcome.error;
          }
        }
      }

      if (succeededItems.length > 0) {
        setData((prev) => [...prev, ...succeededItems]);
      }

      if (newSheets.length > 0) {
        setReferenceSheets((prev) => [...newSheets, ...prev].slice(0, 20));
      }

      const succeededDocs = queuedFiles.length - failedFiles.length;
      if (succeededDocs > 0) {
        const elapsedSeconds = ((performance.now() - startedAt) / 1000).toFixed(1);
        setLastRunSummary({
          rowsAdded: succeededItems.length,
          engineName: lastModelName,
          elapsedSeconds,
          savedPercent,
        });
        playSuccessSound();
      }

      if (batchWarnings.length > 0) {
        setWarning(batchWarnings.join(" "));
      }

      if (failedFiles.length > 0) {
        setFiles(failedFiles);
        if (succeededDocs > 0) {
          setError(
            `Extracted ${succeededDocs} of ${queuedFiles.length} documents. ${failedFiles.length} failed (${firstErrorMessage || "temporary traffic spike"}) and stayed in the queue so you can retry.`
          );
        } else {
          setError(
            firstErrorMessage ||
              "Failed to process files. Please click Extract Cutting List to try again."
          );
        }
      } else {
        setFiles([]);
      }
    } catch (err: any) {
      setError(err?.message || "Failed to process files. Please try again.");
      console.error(err);
    } finally {
      setIsProcessing(false);
      setProcessingStep("");
    }
  };

  const handleDeleteItem = (id: string) => {
    setData((prev) => prev.filter((item) => item.id !== id));
  };

  const handleDuplicateItem = (id: string) => {
    setData((prev) => {
      const idx = prev.findIndex((item) => item.id === id);
      if (idx === -1) return prev;
      const copy: GlassItem = {
        ...prev[idx],
        id: `item-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };

  const handleAddRow = () => {
    const last = data[data.length - 1];
    const newRow: GlassItem = {
      id: `item-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      documentNumber: last?.documentNumber || "Document 1",
      width: "",
      height: "",
      quantity: 1,
      glassType: last?.glassType || "6mm Clear",
      itemCode: "",
      notes: "",
      extraNote: "",
      invoiceCode: last?.invoiceCode || "",
    };
    setData((prev) => [...prev, newRow]);
  };

  const handleUpdateItem = (id: string, field: keyof GlassItem, value: any) => {
    setData((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item))
    );
  };

  const handleBatchFill = (
    field: "documentNumber" | "glassType" | "invoiceCode",
    value: string,
    onlyEmpty: boolean,
    targetIds: string[]
  ) => {
    const idSet = new Set(targetIds);
    setData((prev) =>
      prev.map((item) => {
        if (!idSet.has(item.id)) return item;
        const current = String(item[field] || "").trim();
        if (onlyEmpty && current !== "") return item;
        return { ...item, [field]: value };
      })
    );
  };

  const handleClearData = () => {
    setData([]);
    setLastRunSummary(null);
  };

  const activeModeInfo =
    EXTRACTION_MODES.find((m) => m.id === mode) || EXTRACTION_MODES[1];

  return (
    <div className="min-h-screen bg-[#F6F6F4] text-[#111315] font-sans">
      {/* Clean 3-Zone Top Bar */}
      <header className="bg-white border-b border-neutral-200 sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-14 flex items-center justify-between gap-8">
          <a
            href="#upload"
            className="text-base font-bold tracking-tight text-neutral-950 whitespace-nowrap shrink-0"
          >
            GlassCut Extract
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-neutral-600">
            <a
              href="#upload"
              className="hover:text-neutral-950 transition-colors whitespace-nowrap shrink-0"
            >
              Upload
            </a>
            <a
              href="#cutting-list"
              className="hover:text-neutral-950 transition-colors whitespace-nowrap shrink-0"
            >
              Cutting List
            </a>
            {referenceSheets.length > 0 && (
              <a
                href="#reference-sheets"
                className="hover:text-neutral-950 transition-colors whitespace-nowrap shrink-0"
              >
                Reference Sheets
              </a>
            )}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <PWAInstallButton variant={data.length > 0 ? "secondary" : "primary"} />
            {data.length > 0 ? (
              <button
                type="button"
                onClick={() => exportItemsToCsv(data)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#111315] hover:bg-neutral-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            ) : (
              <a
                href="#cutting-list"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                View Table
              </a>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-5 sm:px-8 py-8 space-y-6">
        {!isOnline && (
          <div className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg text-xs font-medium text-amber-900 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              You are offline. Existing rows remain editable and exportable; reconnect to run AI extraction on new sheets.
            </span>
          </div>
        )}

        {/* Capture & Extraction Section */}
        <section
          id="upload"
          className="bg-white border border-neutral-200 rounded-xl p-5 sm:p-6"
        >
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 mb-5 border-b border-neutral-200">
            <div>
              <h1 className="text-xl font-bold tracking-tight text-neutral-950">
                Extract Glass Cutting Lists
              </h1>
              <p className="mt-1 text-sm text-neutral-600 max-w-xl">
                Upload photos, PDFs, or Word files (.docx / .doc) of handwritten or printed orders. Dimensions, Arabic numerals, quantities, and glass specs are parsed into a clean table.
              </p>
            </div>

            {/* Interactive Segmented Extraction Mode Selector */}
            <div className="flex flex-col items-start md:items-end gap-1.5 shrink-0">
              <div
                className="inline-flex items-center p-1 bg-neutral-100 border border-neutral-200 rounded-lg"
                role="tablist"
                aria-label="Extraction speed and accuracy mode"
              >
                {EXTRACTION_MODES.map((opt) => {
                  const active = mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      disabled={isProcessing}
                      onClick={() => setMode(opt.id)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                        active
                          ? "bg-white text-neutral-950 shadow-xs"
                          : "text-neutral-600 hover:text-neutral-950"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-neutral-500 text-left md:text-right">
                <span className="font-medium text-neutral-700">{activeModeInfo.engineLabel}</span>
                {" · "}
                {activeModeInfo.description}
              </p>
            </div>
          </div>

          <FileUpload onFilesSelected={handleFilesSelected} isProcessing={isProcessing} />
          <FileList
            files={files}
            onRemove={handleRemoveFile}
            disabled={isProcessing}
            startDocumentNumber={nextDocumentNumber}
          />

          {/* Action Footer */}
          {(files.length > 0 || lastRunSummary) && (
            <div className="mt-5 pt-4 border-t border-neutral-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-neutral-500">
                {isProcessing ? (
                  <span className="inline-flex items-center gap-2 font-medium text-neutral-800">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {processingStep}
                  </span>
                ) : lastRunSummary ? (
                  <span className="font-mono tabular-nums">
                    Added <strong className="text-neutral-900">{lastRunSummary.rowsAdded}</strong>{" "}
                    rows in <strong className="text-neutral-900">{lastRunSummary.elapsedSeconds}s</strong>
                    {" · "}
                    <span className="font-sans">{lastRunSummary.engineName}</span>
                    {lastRunSummary.savedPercent > 5 && (
                      <>
                        {" · "}
                        <span className="font-sans">
                          Images compressed {lastRunSummary.savedPercent}%
                        </span>
                      </>
                    )}
                  </span>
                ) : (
                  <span>Ready to extract {files.length} queued {files.length === 1 ? "sheet" : "sheets"}.</span>
                )}
              </div>

              {files.length > 0 && (
                <button
                  type="button"
                  onClick={handleProcess}
                  disabled={isProcessing || !isOnline}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#111315] hover:bg-neutral-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {isProcessing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Extracting...
                    </>
                  ) : (
                    <>
                      Extract Cutting List
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              )}
            </div>
          )}

          {warning && (
            <div className="mt-4 px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <span>{warning}</span>
            </div>
          )}

          {error && (
            <div className="mt-4 px-4 py-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span>{error}</span>
            </div>
          )}
        </section>

        {/* Processed Source Reference Sheets (for quick visual verification) */}
        {referenceSheets.length > 0 && (
          <section
            id="reference-sheets"
            className="bg-white border border-neutral-200 rounded-xl px-5 py-4"
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-neutral-500" />
                <h2 className="text-sm font-semibold text-neutral-900">
                  Reference Sheets ({referenceSheets.length})
                </h2>
                <span className="text-xs text-neutral-500 hidden sm:inline">
                  · Click any sheet to zoom and verify handwritten numbers
                </span>
              </div>
              <button
                type="button"
                onClick={() => setReferenceSheets([])}
                className="text-xs text-neutral-500 hover:text-neutral-900 cursor-pointer"
              >
                Hide
              </button>
            </div>

            <div className="flex items-center gap-3 overflow-x-auto pb-1">
              {referenceSheets.map((sheet) => (
                <button
                  key={sheet.id}
                  type="button"
                  onClick={() => {
                    setActiveSheet(sheet);
                    setIsZoomed(false);
                  }}
                  className="group shrink-0 flex items-center gap-2.5 p-2 bg-neutral-50 hover:bg-neutral-100 border border-neutral-200 rounded-lg text-left transition-colors cursor-pointer"
                >
                  <img
                    src={sheet.previewUrl}
                    alt={sheet.name}
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded object-cover border border-neutral-200 bg-white"
                  />
                  <div className="max-w-[150px]">
                    <p className="text-xs font-medium text-neutral-900 truncate">{sheet.name}</p>
                    <p className="text-[11px] text-neutral-500 font-mono tabular-nums">
                      <span className="font-semibold text-neutral-800">
                        Document {sheet.documentNumber}
                      </span>
                      {" · "}
                      {sheet.extractedAt}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Editable Data Grid */}
        <DataGrid
          data={data}
          isProcessing={isProcessing}
          unit={unit}
          onUnitChange={setUnit}
          onDelete={handleDeleteItem}
          onDuplicate={handleDuplicateItem}
          onAddRow={handleAddRow}
          onUpdate={handleUpdateItem}
          onBatchFill={handleBatchFill}
          onClear={handleClearData}
        />
      </main>

      {/* Reference Sheet Zoom Lightbox */}
      {activeSheet && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex flex-col p-4 sm:p-6"
          onClick={() => {
            setActiveSheet(null);
            setIsZoomed(false);
          }}
        >
          <div
            className="max-w-5xl w-full mx-auto flex items-center justify-between text-white pb-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="truncate pr-4">
              <p className="text-sm font-semibold truncate">
                Document {activeSheet.documentNumber} · {activeSheet.name}
              </p>
              <p className="text-xs text-neutral-300">Extracted at {activeSheet.extractedAt}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsZoomed((z) => !z)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white/10 hover:bg-white/20 rounded-lg transition-colors cursor-pointer"
              >
                {isZoomed ? (
                  <>
                    <ZoomOut className="w-3.5 h-3.5" />
                    Fit
                  </>
                ) : (
                  <>
                    <ZoomIn className="w-3.5 h-3.5" />
                    Zoom 175%
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveSheet(null);
                  setIsZoomed(false);
                }}
                aria-label="Close preview"
                className="p-1.5 bg-white/10 hover:bg-white/20 rounded-lg transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            className="flex-1 overflow-auto flex items-start justify-center rounded-xl bg-neutral-950/60 border border-white/10 p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={activeSheet.previewUrl}
              alt={activeSheet.name}
              referrerPolicy="no-referrer"
              onClick={() => setIsZoomed((z) => !z)}
              className={`rounded transition-transform duration-150 cursor-zoom-in ${
                isZoomed ? "w-[175%] max-w-none cursor-zoom-out" : "max-h-[80vh] w-auto object-contain"
              }`}
            />
          </div>
        </div>
      )}
    </div>
  );
}
