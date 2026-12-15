import React, { useState } from "react";
import { Download, Share } from "lucide-react";
import { usePWAInstall } from "@/hooks/usePWAInstall";

interface PWAInstallButtonProps {
  variant?: "primary" | "secondary";
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = "secondary",
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const buttonClasses =
    variant === "primary"
      ? "inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#111315] hover:bg-neutral-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
      : "inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-800 bg-white border border-neutral-300 hover:bg-neutral-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0";

  if (isInstallable) {
    return (
      <button type="button" onClick={install} className={buttonClasses}>
        <Download className="w-3.5 h-3.5" />
        Install App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={buttonClasses}
        >
          <Share className="w-3.5 h-3.5" />
          Install on iOS
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              className="w-full max-w-sm rounded-xl bg-white border border-neutral-200 p-6 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-base font-semibold text-neutral-900">
                Install GlassCut on iPhone / iPad
              </h3>
              <ol className="mt-3 space-y-2 text-sm text-neutral-600 list-decimal list-inside">
                <li>
                  Tap the <strong className="text-neutral-900">Share</strong>{" "}
                  button in Safari&apos;s toolbar.
                </li>
                <li>
                  Scroll down and tap{" "}
                  <strong className="text-neutral-900">
                    Add to Home Screen
                  </strong>
                  .
                </li>
                <li>
                  Tap <strong className="text-neutral-900">Add</strong> to
                  launch GlassCut like a native app.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-lg bg-[#111315] py-2 text-xs font-medium text-white hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
