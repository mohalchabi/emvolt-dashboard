"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Download, FileDown, Loader2, Share2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Dictionary } from "@/lib/i18n";

/**
 * Makes one person's end-of-day PDF and hands it on.
 *
 * Two taps rather than one on purpose: a phone only opens its share sheet
 * straight from a tap, and the few seconds it takes to print the PDF on the
 * server are long enough for the browser to stop counting it as one. So the
 * first tap makes the file, and the second shares it — to WhatsApp, or
 * anywhere else the share sheet offers. Where the browser can't share files
 * (most desktops) it's an ordinary download.
 */
export function EodPdfButton({
  staffId,
  dayKey,
  size = "sm",
  t,
}: {
  staffId: string;
  dayKey: string;
  size?: "sm" | "default";
  t: Dictionary["eodPdf"];
}) {
  const [state, setState] = useState<"idle" | "preparing" | "ready">("idle");
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [url]);

  async function prepare() {
    setState("preparing");
    try {
      const res = await fetch(`/api/reports/eod/${encodeURIComponent(staffId)}?day=${encodeURIComponent(dayKey)}`);
      if (!res.ok || res.headers.get("content-type") !== "application/pdf") throw new Error(String(res.status));
      const blob = await res.blob();
      const name = filenameFrom(res.headers.get("content-disposition")) ?? `Daily Report ${dayKey.split("-").reverse().join("-")}.pdf`;
      const f = new File([blob], name, { type: "application/pdf" });
      setFile(f);
      setUrl(URL.createObjectURL(f));
      setState("ready");
    } catch {
      setState("idle");
      toast.error(t.failed);
    }
  }

  async function share() {
    if (!file) return;
    try {
      await navigator.share({ files: [file], title: file.name });
    } catch (e) {
      // Closing the sheet without picking anything isn't a failure.
      if ((e as Error)?.name !== "AbortError") toast.error(t.failed);
    }
  }

  const canShare =
    typeof navigator !== "undefined" &&
    !!file &&
    typeof navigator.canShare === "function" &&
    navigator.canShare({ files: [file] });

  if (state === "ready" && file && url) {
    return (
      <div className="flex flex-wrap gap-2">
        {canShare && (
          <Button size={size} onClick={share}>
            <Share2 className="size-4" />
            {t.share}
          </Button>
        )}
        <a
          href={url}
          download={file.name}
          className={cn(buttonVariants({ variant: canShare ? "outline" : "default", size }))}
        >
          <Download className="size-4" />
          {t.download}
        </a>
      </div>
    );
  }

  return (
    <Button variant="outline" size={size} onClick={prepare} disabled={state === "preparing"}>
      {state === "preparing" ? <Loader2 className="size-4 animate-spin" /> : <FileDown className="size-4" />}
      {state === "preparing" ? t.preparing : t.pdf}
    </Button>
  );
}

function filenameFrom(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      /* fall through to the plain name */
    }
  }
  return /filename="([^"]+)"/i.exec(header)?.[1] ?? null;
}
