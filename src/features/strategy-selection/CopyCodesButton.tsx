import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

/** 复制本列表全部股票代码（每行一个），方便粘贴到同花顺等软件的自选股。 */
export function CopyCodesButton({ codes }: { codes: string[] }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);
  if (!codes.length) return null;
  const copy = async () => {
    const text = codes.join("\n");
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const area = document.createElement("textarea");
        area.value = text;
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        if (!ok) throw new Error("copy failed");
      }
      setState("done");
    } catch {
      setState("failed");
    }
  };
  return (
    <button
      type="button"
      className="secondary-btn strategy-copy-codes"
      onClick={() => void copy()}
      title="复制全部股票代码（每行一个），可粘贴到同花顺等软件导入自选"
    >
      {state === "done" ? <Check size={15} /> : <Copy size={15} />}
      {state === "done" ? `已复制 ${codes.length} 只` : state === "failed" ? "复制失败" : `复制代码（${codes.length}）`}
    </button>
  );
}
