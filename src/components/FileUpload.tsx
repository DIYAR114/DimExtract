import React, { useCallback, useEffect, useMemo } from "react";
import { useDropzone } from "react-dropzone";
import { Upload, FileText, X, ClipboardPaste } from "lucide-react";
import { cn } from "@/lib/utils";

interface FileUploadProps {
  onFilesSelected: (files: File[]) => void;
  isProcessing: boolean;
}

const WORD_MIME_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
]);

function isSupportedUploadFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    file.type.startsWith("image/") ||
    file.type === "application/pdf" ||
    WORD_MIME_TYPES.has(file.type) ||
    lower.endsWith(".docx") ||
    lower.endsWith(".doc") ||
    lower.endsWith(".pdf")
  );
}

function getDocBadgeLabel(file: File): string {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".docx") || file.type.includes("wordprocessingml")) return "DOCX";
  if (lower.endsWith(".doc") || file.type === "application/msword") return "DOC";
  if (lower.endsWith(".pdf") || file.type === "application/pdf") return "PDF";
  return "FILE";
}

export function FileUpload({ onFilesSelected, isProcessing }: FileUploadProps) {
  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      if (acceptedFiles.length > 0) {
        onFilesSelected(acceptedFiles);
      }
    },
    [onFilesSelected]
  );

  // Support pasting screenshots or copied images/files directly with Ctrl+V / Cmd+V
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (isProcessing) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      const items = event.clipboardData?.items;
      if (!items) return;

      const pastedFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file && isSupportedUploadFile(file)) {
            const ext = file.type.split("/")[1] || "png";
            const namedFile =
              file.name && file.name !== "image.png"
                ? file
                : new File(
                    [file],
                    `pasted-sheet-${new Date().toTimeString().slice(0, 8).replace(/:/g, "")}.${ext}`,
                    { type: file.type }
                  );
            pastedFiles.push(namedFile);
          }
        }
      }

      if (pastedFiles.length > 0) {
        event.preventDefault();
        onFilesSelected(pastedFiles);
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [isProcessing, onFilesSelected]);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      "image/*": [".png", ".jpg", ".jpeg", ".webp", ".heic"],
      "application/pdf": [".pdf"],
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
      "application/msword": [".doc"],
    },
    disabled: isProcessing,
    multiple: true,
  } as any);

  return (
    <div
      {...getRootProps()}
      className={cn(
        "border border-dashed rounded-xl px-6 py-9 transition-colors duration-150 cursor-pointer flex flex-col items-center justify-center text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900",
        isDragActive
          ? "border-neutral-900 bg-neutral-100/80"
          : "border-neutral-300 bg-neutral-50/50 hover:border-neutral-500 hover:bg-neutral-50",
        isProcessing && "opacity-50 cursor-not-allowed"
      )}
    >
      <input {...getInputProps()} />
      <div className="w-11 h-11 rounded-lg bg-white border border-neutral-200 flex items-center justify-center mb-3.5 text-neutral-700">
        <Upload className="w-5 h-5" />
      </div>
      <p className="text-sm font-semibold text-neutral-900">
        {isDragActive
          ? "Drop cutting sheets to queue them"
          : "Drop photos, PDFs, or Word files here, or click to browse"}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2 text-xs text-neutral-500">
        <span>JPG, PNG, WEBP, PDF, DOC, DOCX</span>
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1">
          <ClipboardPaste className="w-3.5 h-3.5" />
          Press Ctrl+V to paste screenshots
        </span>
        <span aria-hidden="true">·</span>
        <span>Tables &amp; embedded photos supported</span>
      </div>
    </div>
  );
}

interface FileListProps {
  files: File[];
  onRemove: (index: number) => void;
  disabled?: boolean;
  startDocumentNumber?: number;
}

export function FileList({
  files,
  onRemove,
  disabled,
  startDocumentNumber = 1,
}: FileListProps) {
  const previews = useMemo(() => {
    return files.map((file) =>
      file.type.startsWith("image/") ? URL.createObjectURL(file) : null
    );
  }, [files]);

  useEffect(() => {
    return () => {
      previews.forEach((url) => {
        if (url) URL.revokeObjectURL(url);
      });
    };
  }, [previews]);

  if (files.length === 0) return null;

  const totalSizeKb = files.reduce((sum, f) => sum + f.size, 0) / 1024;
  const totalSizeLabel =
    totalSizeKb >= 1024
      ? `${(totalSizeKb / 1024).toFixed(2)} MB`
      : `${totalSizeKb.toFixed(0)} KB`;

  return (
    <div className="mt-5">
      <div className="flex items-center justify-between text-xs text-neutral-500 mb-2.5">
        <span className="font-medium text-neutral-700">
          Queued for extraction ({files.length} {files.length === 1 ? "file" : "files"})
        </span>
        <span className="font-mono tabular-nums">{totalSizeLabel}</span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {files.map((file, index) => {
          const previewUrl = previews[index];
          const docLabel = getDocBadgeLabel(file);
          const isWord = docLabel === "DOCX" || docLabel === "DOC";
          const docNumber = startDocumentNumber + index;
          return (
            <div
              key={`${file.name}-${file.size}-${index}`}
              className="relative group bg-white border border-neutral-200 rounded-lg p-2.5 flex items-center gap-3"
            >
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt={file.name}
                  referrerPolicy="no-referrer"
                  className="w-11 h-11 rounded object-cover border border-neutral-200 shrink-0 bg-neutral-100"
                />
              ) : (
                <div
                  className={cn(
                    "w-11 h-11 rounded border flex flex-col items-center justify-center shrink-0",
                    isWord
                      ? "bg-blue-50/70 border-blue-200 text-blue-700"
                      : "bg-neutral-100 border-neutral-200 text-neutral-600"
                  )}
                >
                  <FileText className="w-4 h-4" />
                  <span className="text-[9px] font-mono font-semibold leading-none mt-0.5">
                    {docLabel}
                  </span>
                </div>
              )}
              <div className="flex-1 min-w-0 pr-5">
                <p className="text-xs font-medium text-neutral-900 truncate" title={file.name}>
                  {file.name}
                </p>
                <p className="text-[11px] font-mono tabular-nums text-neutral-500 mt-0.5">
                  <span className="font-semibold text-neutral-800">Document {docNumber}</span>
                  {" · "}
                  {(file.size / 1024).toFixed(0)} KB
                </p>
              </div>
              <button
                type="button"
                onClick={() => onRemove(index)}
                disabled={disabled}
                aria-label={`Remove ${file.name}`}
                className="absolute top-2 right-2 p-1 rounded text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer disabled:opacity-40"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
