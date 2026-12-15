import React, { useMemo, useState } from "react";
import { GlassItem, parseNumericValue, validateGlassItem } from "@/lib/gemini";
import {
  Trash2,
  Download,
  Copy,
  Check,
  Plus,
  Search,
  AlertTriangle,
  Layers,
  CopyPlus,
  X,
} from "lucide-react";
import Papa from "papaparse";

export type DimensionUnit = "cm" | "mm";

interface DataGridProps {
  data: GlassItem[];
  isProcessing?: boolean;
  unit: DimensionUnit;
  onUnitChange: (unit: DimensionUnit) => void;
  onDelete: (id: string) => void;
  onDuplicate: (id: string) => void;
  onAddRow: () => void;
  onUpdate: (id: string, field: keyof GlassItem, value: any) => void;
  onBatchFill: (
    field: "documentNumber" | "glassType" | "invoiceCode",
    value: string,
    onlyEmpty: boolean,
    targetIds: string[]
  ) => void;
  onClear: () => void;
}

export function exportItemsToCsv(data: GlassItem[]) {
  const csvData = data.map((item) => ({
    Width: item.width,
    Height: item.height,
    Qty: item.quantity,
    Code: item.itemCode || "",
    "Doc #": item.documentNumber || "",
    "Glass Type": item.glassType,
    Notes: item.notes || "",
    "Extra Note": item.extraNote || "",
    "Invoice Code": item.invoiceCode || "",
  }));
  // Prepend UTF-8 BOM so Microsoft Excel preserves Arabic notes cleanly
  const csv = "\uFEFF" + Papa.unparse(csvData);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.setAttribute("href", url);
  link.setAttribute("download", `glass_orders_${new Date().toISOString().slice(0, 10)}.csv`);
  link.style.visibility = "hidden";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DataGrid({
  data,
  isProcessing = false,
  unit,
  onUnitChange,
  onDelete,
  onDuplicate,
  onAddRow,
  onUpdate,
  onBatchFill,
  onClear,
}: DataGridProps) {
  const [showConfirm, setShowConfirm] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [copiedExcel, setCopiedExcel] = useState(false);
  const [showBatchPanel, setShowBatchPanel] = useState(false);
  const [batchField, setBatchField] = useState<"documentNumber" | "glassType" | "invoiceCode">(
    "glassType"
  );
  const [batchValue, setBatchValue] = useState("");
  const [batchOnlyEmpty, setBatchOnlyEmpty] = useState(true);

  const validations = useMemo(() => {
    const map = new Map<string, ReturnType<typeof validateGlassItem>>();
    for (const item of data) {
      map.set(item.id, validateGlassItem(item));
    }
    return map;
  }, [data]);

  const stats = useMemo(() => {
    let totalPieces = 0;
    let totalAreaM2 = 0;
    let flaggedCount = 0;
    const glassTypes = new Set<string>();
    const divisor = unit === "mm" ? 1_000_000 : 10_000;

    for (const item of data) {
      const v = validations.get(item.id);
      if (v?.hasIssue) flaggedCount++;

      const qty = Number.isFinite(Number(item.quantity)) ? Math.max(0, Number(item.quantity)) : 0;
      totalPieces += qty;

      const w = parseNumericValue(item.width);
      const h = parseNumericValue(item.height);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && qty > 0) {
        totalAreaM2 += (w * h * qty) / divisor;
      }

      const gt = (item.glassType || "").trim();
      if (gt) glassTypes.add(gt.toLowerCase());
    }

    return {
      rows: data.length,
      totalPieces,
      totalAreaM2,
      uniqueGlassTypes: glassTypes.size,
      flaggedCount,
    };
  }, [data, validations, unit]);

  const filteredData = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return data.filter((item) => {
      if (onlyFlagged && !validations.get(item.id)?.hasIssue) {
        return false;
      }
      if (!q) return true;
      return (
        String(item.documentNumber || "").toLowerCase().includes(q) ||
        `doc ${String(item.documentNumber || "").toLowerCase()}`.includes(q) ||
        String(item.width).toLowerCase().includes(q) ||
        String(item.height).toLowerCase().includes(q) ||
        String(item.glassType || "").toLowerCase().includes(q) ||
        String(item.itemCode || "").toLowerCase().includes(q) ||
        String(item.invoiceCode || "").toLowerCase().includes(q) ||
        String(item.notes || "").toLowerCase().includes(q) ||
        String(item.extraNote || "").toLowerCase().includes(q)
      );
    });
  }, [data, searchQuery, onlyFlagged, validations]);

  const handleCopyForExcel = async () => {
    const headers = [
      "Width",
      "Height",
      "Qty",
      "Code",
      "Doc #",
      "Glass Type",
      "Notes",
      "Extra Note",
      "Invoice Code",
    ];
    const rows = filteredData.map((item) =>
      [
        item.width ?? "",
        item.height ?? "",
        item.quantity ?? "",
        item.itemCode ?? "",
        item.documentNumber ?? "",
        item.glassType ?? "",
        item.notes ?? "",
        item.extraNote ?? "",
        item.invoiceCode ?? "",
      ]
        .map((cell) => String(cell).replace(/\t|\r|\n/g, " "))
        .join("\t")
    );
    const tsv = [headers.join("\t"), ...rows].join("\n");
    try {
      await navigator.clipboard.writeText(tsv);
      setCopiedExcel(true);
      setTimeout(() => setCopiedExcel(false), 1800);
    } catch {
      // Fallback copy
      const ta = document.createElement("textarea");
      ta.value = tsv;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopiedExcel(true);
      setTimeout(() => setCopiedExcel(false), 1800);
    }
  };

  const handleApplyBatch = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = batchValue.trim();
    if (!cleaned) return;
    onBatchFill(
      batchField,
      cleaned,
      batchOnlyEmpty,
      filteredData.map((i) => i.id)
    );
    setBatchValue("");
    setShowBatchPanel(false);
  };

  if (data.length === 0 && !isProcessing) {
    return (
      <section
        id="cutting-list"
        className="bg-white border border-neutral-200 rounded-xl px-6 py-12 text-center"
      >
        <h2 className="text-base font-semibold text-neutral-900">No cutting rows yet</h2>
        <p className="mt-1.5 text-sm text-neutral-500 max-w-md mx-auto">
          Upload or paste a cutting sheet above to extract dimensions, quantities, glass types, and invoice codes into this editable table.
        </p>
        <button
          type="button"
          onClick={onAddRow}
          className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Manual Row
        </button>
      </section>
    );
  }

  return (
    <section id="cutting-list" className="bg-white border border-neutral-200 rounded-xl overflow-hidden">
      {/* Header & Primary Table Actions */}
      <div className="px-5 py-4 border-b border-neutral-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-neutral-900">Cutting List</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500 font-mono tabular-nums">
            <span>
              <strong className="font-semibold text-neutral-900">{stats.rows}</strong> rows
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="font-semibold text-neutral-900">{stats.totalPieces}</strong> pcs
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="font-semibold text-neutral-900">
                {stats.totalAreaM2.toFixed(2)}
              </strong>{" "}
              m²
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="font-semibold text-neutral-900">{stats.uniqueGlassTypes}</strong>{" "}
              {stats.uniqueGlassTypes === 1 ? "glass type" : "glass types"}
            </span>
            {stats.flaggedCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setOnlyFlagged((prev) => !prev)}
                  className="inline-flex items-center gap-1 font-sans font-medium text-amber-700 hover:text-amber-900 underline underline-offset-2 cursor-pointer"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {stats.flaggedCount} {stats.flaggedCount === 1 ? "row needs" : "rows need"} check
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Dimension Unit Toggle for m² calculation */}
          <div
            className="inline-flex items-center p-0.5 bg-neutral-100 rounded-lg border border-neutral-200 text-xs"
            role="group"
            aria-label="Dimension unit for area calculation"
          >
            <button
              type="button"
              onClick={() => onUnitChange("cm")}
              className={`px-2.5 py-1 rounded-md font-mono font-medium transition-colors cursor-pointer whitespace-nowrap ${
                unit === "cm"
                  ? "bg-white text-neutral-900 shadow-xs"
                  : "text-neutral-500 hover:text-neutral-800"
              }`}
            >
              cm
            </button>
            <button
              type="button"
              onClick={() => onUnitChange("mm")}
              className={`px-2.5 py-1 rounded-md font-mono font-medium transition-colors cursor-pointer whitespace-nowrap ${
                unit === "mm"
                  ? "bg-white text-neutral-900 shadow-xs"
                  : "text-neutral-500 hover:text-neutral-800"
              }`}
            >
              mm
            </button>
          </div>

          <button
            type="button"
            onClick={handleCopyForExcel}
            disabled={filteredData.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-700 bg-white border border-neutral-300 hover:bg-neutral-50 rounded-lg transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
          >
            {copiedExcel ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-700" />
                Copied TSV
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy for Excel
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => exportItemsToCsv(data)}
            disabled={data.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#111315] hover:bg-neutral-800 rounded-lg transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Filter & Bulk Action Toolbar */}
      <div className="px-5 py-3 bg-neutral-50/70 border-b border-neutral-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-1 max-w-md">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter dimensions, glass type, invoice, notes..."
              className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-neutral-300 rounded-lg text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-900/15 focus:border-neutral-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {stats.flaggedCount > 0 && (
            <button
              type="button"
              onClick={() => setOnlyFlagged((prev) => !prev)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                onlyFlagged
                  ? "bg-amber-50 border-amber-300 text-amber-900"
                  : "bg-white border-neutral-300 text-neutral-600 hover:text-neutral-900"
              }`}
            >
              Flagged ({stats.flaggedCount})
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onAddRow}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-neutral-700 bg-white border border-neutral-300 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Row
          </button>

          <button
            type="button"
            onClick={() => setShowBatchPanel((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
              showBatchPanel
                ? "bg-neutral-900 text-white border-neutral-900"
                : "text-neutral-700 bg-white border-neutral-300 hover:bg-neutral-100"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            Batch Fill
          </button>

          {showConfirm ? (
            <div className="flex items-center gap-1.5 bg-white px-2.5 py-1 rounded-lg border border-red-200">
              <span className="text-xs text-neutral-600">Clear {data.length} rows?</span>
              <button
                type="button"
                onClick={() => {
                  onClear();
                  setShowConfirm(false);
                }}
                className="bg-red-600 hover:bg-red-700 text-white font-medium text-xs px-2 py-0.5 rounded cursor-pointer"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setShowConfirm(false)}
                className="text-neutral-500 hover:text-neutral-800 text-xs px-1.5 py-0.5 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowConfirm(true)}
              className="px-2.5 py-1.5 text-xs font-medium text-neutral-500 hover:text-red-600 transition-colors cursor-pointer whitespace-nowrap"
            >
              Clear All
            </button>
          )}
        </div>
      </div>

      {/* Inline Batch Fill Bar */}
      {showBatchPanel && (
        <form
          onSubmit={handleApplyBatch}
          className="px-5 py-3 bg-neutral-100/70 border-b border-neutral-200 flex flex-wrap items-center gap-3 text-xs"
        >
          <span className="font-medium text-neutral-800">Fill column:</span>
          <select
            value={batchField}
            onChange={(e) =>
              setBatchField(e.target.value as "documentNumber" | "glassType" | "invoiceCode")
            }
            className="bg-white border border-neutral-300 rounded-md px-2.5 py-1.5 text-xs font-medium text-neutral-900 focus:outline-none focus:ring-2 focus:ring-neutral-900/15"
          >
            <option value="documentNumber">Doc #</option>
            <option value="glassType">Glass Type</option>
            <option value="invoiceCode">Invoice Code</option>
          </select>
          <input
            type="text"
            value={batchValue}
            onChange={(e) => setBatchValue(e.target.value)}
            placeholder={
              batchField === "documentNumber"
                ? "e.g. Document 1"
                : batchField === "glassType"
                ? "e.g. 6mm Clear Tempered"
                : "e.g. INV-204"
            }
            className="bg-white border border-neutral-300 rounded-md px-2.5 py-1.5 text-xs text-neutral-900 w-52 focus:outline-none focus:ring-2 focus:ring-neutral-900/15"
          />
          <label className="inline-flex items-center gap-1.5 text-neutral-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={batchOnlyEmpty}
              onChange={(e) => setBatchOnlyEmpty(e.target.checked)}
              className="rounded border-neutral-300 text-neutral-900 focus:ring-neutral-900"
            />
            Empty cells only
          </label>
          <button
            type="submit"
            disabled={!batchValue.trim()}
            className="px-3 py-1.5 bg-neutral-900 text-white font-medium rounded-md hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
          >
            Apply to {filteredData.length} visible
          </button>
        </form>
      )}

      {/* High-Density Tabular Grid */}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-500 font-medium">
              <th className="py-2.5 pl-4 pr-2 w-10 text-right font-mono">#</th>
              <th className="py-2.5 px-2 w-24 text-right">Width ({unit})</th>
              <th className="py-2.5 px-2 w-24 text-right">Height ({unit})</th>
              <th className="py-2.5 px-2 w-18 text-right">Qty</th>
              <th className="py-2.5 px-2 w-24">Code</th>
              <th className="py-2.5 px-2 min-w-[116px] whitespace-nowrap">Doc #</th>
              <th className="py-2.5 px-2 min-w-[140px]">Glass Type</th>
              <th className="py-2.5 px-2 min-w-[130px]">Notes</th>
              <th className="py-2.5 px-2 min-w-[120px]">Extra Note</th>
              <th className="py-2.5 px-2 w-28 whitespace-nowrap">Invoice Code</th>
              <th className="py-2.5 pl-2 pr-4 w-20 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {isProcessing &&
              data.length === 0 &&
              Array.from({ length: 5 }).map((_, i) => (
                <tr key={`skeleton-${i}`} className="h-10">
                  <td colSpan={11} className="px-4 py-2">
                    <div className="h-5 bg-neutral-100 rounded animate-pulse" />
                  </td>
                </tr>
              ))}

            {filteredData.map((item, idx) => {
              const check = validations.get(item.id);
              return (
                <tr
                  key={item.id}
                  className={`group transition-colors ${
                    check?.hasIssue ? "bg-amber-50/40 hover:bg-amber-50/70" : "hover:bg-neutral-50"
                  }`}
                >
                  <td className="py-1.5 pl-4 pr-2 text-right font-mono tabular-nums text-neutral-400">
                    {check?.hasIssue ? (
                      <span
                        title={check.reasons.join(" · ")}
                        className="inline-flex items-center gap-1 text-amber-700 font-medium"
                      >
                        <AlertTriangle className="w-3 h-3" />
                        {idx + 1}
                      </span>
                    ) : (
                      idx + 1
                    )}
                  </td>
                  <td className="p-1.5">
                    <input
                      type="text"
                      value={item.width}
                      onChange={(e) => onUpdate(item.id, "width", e.target.value)}
                      aria-label={`Row ${idx + 1} width`}
                      className={`w-full text-right font-mono tabular-nums text-[13px] rounded px-2 py-1 focus:outline-none focus:ring-2 ${
                        check?.widthInvalid
                          ? "bg-red-50 border border-red-300 text-red-800 focus:ring-red-200"
                          : "bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-neutral-400 focus:ring-neutral-900/10 text-neutral-900"
                      }`}
                    />
                  </td>
                  <td className="p-1.5">
                    <input
                      type="text"
                      value={item.height}
                      onChange={(e) => onUpdate(item.id, "height", e.target.value)}
                      aria-label={`Row ${idx + 1} height`}
                      className={`w-full text-right font-mono tabular-nums text-[13px] rounded px-2 py-1 focus:outline-none focus:ring-2 ${
                        check?.heightInvalid
                          ? "bg-red-50 border border-red-300 text-red-800 focus:ring-red-200"
                          : "bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-neutral-400 focus:ring-neutral-900/10 text-neutral-900"
                      }`}
                    />
                  </td>
                  <td className="p-1.5">
                    <input
                      type="number"
                      min={1}
                      value={item.quantity}
                      onChange={(e) => onUpdate(item.id, "quantity", parseInt(e.target.value, 10) || 0)}
                      aria-label={`Row ${idx + 1} quantity`}
                      className={`w-full text-right font-mono tabular-nums text-[13px] rounded px-2 py-1 focus:outline-none focus:ring-2 ${
                        check?.qtyInvalid
                          ? "bg-red-50 border border-red-300 text-red-800 focus:ring-red-200"
                          : "bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-neutral-400 focus:ring-neutral-900/10 text-neutral-900"
                      }`}
                    />
                  </td>
                  <td className="p-1.5">
                    <input
                      type="text"
                      value={item.itemCode || ""}
                      onChange={(e) => onUpdate(item.id, "itemCode", e.target.value)}
                      placeholder="—"
                      aria-label={`Row ${idx + 1} item code`}
                      className="w-full bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 rounded px-2 py-1 font-mono text-neutral-700 placeholder:text-neutral-300"
                    />
                  </td>
                  <td className="p-1.5">
                    <input
                      type="text"
                      value={item.documentNumber || ""}
                      onChange={(e) => onUpdate(item.id, "documentNumber", e.target.value)}
                      placeholder="—"
                      title={item.sourceFile ? `${item.documentNumber || ""}: ${item.sourceFile}` : undefined}
                      aria-label={`Row ${idx + 1} document number`}
                      className="w-full font-mono tabular-nums font-medium text-[12px] bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 rounded px-2 py-1 text-neutral-900 placeholder:text-neutral-300"
                    />
                  </td>
                  <td className="p-1.5">
                    <input
                      type="text"
                      value={item.glassType}
                      onChange={(e) => onUpdate(item.id, "glassType", e.target.value)}
                      aria-label={`Row ${idx + 1} glass type`}
                      className="w-full bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 rounded px-2 py-1 text-neutral-900 font-medium"
                    />
                  </td>
                  <td className="p-1.5">
                    <input
                      type="text"
                      value={item.notes || ""}
                      onChange={(e) => onUpdate(item.id, "notes", e.target.value)}
                      placeholder="—"
                      aria-label={`Row ${idx + 1} notes`}
                      className="w-full bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 rounded px-2 py-1 text-neutral-600 placeholder:text-neutral-300"
                    />
                  </td>
                  <td className="p-1.5">
                    <input
                      type="text"
                      value={item.extraNote || ""}
                      onChange={(e) => onUpdate(item.id, "extraNote", e.target.value)}
                      placeholder="—"
                      aria-label={`Row ${idx + 1} extra note`}
                      className="w-full bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 rounded px-2 py-1 text-neutral-600 placeholder:text-neutral-300"
                    />
                  </td>
                  <td className="p-1.5">
                    <input
                      type="text"
                      value={item.invoiceCode || ""}
                      onChange={(e) => onUpdate(item.id, "invoiceCode", e.target.value)}
                      placeholder="—"
                      aria-label={`Row ${idx + 1} invoice code`}
                      className="w-full bg-transparent border border-transparent hover:border-neutral-200 focus:bg-white focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 rounded px-2 py-1 font-mono text-neutral-800 placeholder:text-neutral-300"
                    />
                  </td>
                  <td className="py-1.5 pl-2 pr-4 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onDuplicate(item.id)}
                      title="Duplicate row"
                      aria-label={`Duplicate row ${idx + 1}`}
                      className="p-1.5 rounded text-neutral-400 hover:text-neutral-900 hover:bg-neutral-200/60 transition-colors cursor-pointer"
                    >
                      <CopyPlus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(item.id)}
                      title="Delete row"
                      aria-label={`Delete row ${idx + 1}`}
                      className="p-1.5 rounded text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              );
            })}

            {filteredData.length === 0 && data.length > 0 && (
              <tr>
                <td colSpan={11} className="px-5 py-8 text-center text-neutral-500">
                  No rows match your current filter.{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setOnlyFlagged(false);
                    }}
                    className="text-neutral-900 underline underline-offset-2 font-medium cursor-pointer"
                  >
                    Reset filters
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
