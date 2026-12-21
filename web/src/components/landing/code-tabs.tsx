"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { API_BASE } from "./constants";


const SAMPLES = {
  curl: `curl ${API_BASE}/v0/inboxes \\
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"username":"jane","domain":"acme.ai"}'`,
  TypeScript: `const res = await fetch("${API_BASE}/v0/inboxes", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.RABBITMAIL_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ username: "jane", domain: "acme.ai" }),
});
const inbox = await res.json();`,
  Python: `import os, requests

inbox = requests.post(
    "${API_BASE}/v0/inboxes",
    headers={"Authorization": f"Bearer {os.environ['RABBITMAIL_API_KEY']}"},
    json={"username": "jane", "domain": "acme.ai"},
).json()`,
  MCP: `{
  "name": "create_inbox",
  "arguments": {
    "username": "jane",
    "domain": "acme.ai",
    "metadata": { "source_id": "acme-site" }
  }
}`,
} as const;

type Lang = keyof typeof SAMPLES;

const RESPONSE = `{
  "inbox_id": "jane@acme.ai",
  "email": "jane@acme.ai",
  "domain": "acme.ai",
  "pod_id": "6f1c0b52-…",
  "metadata": {},
  "display_name": null,
  "created_at": "2026-12-21T10:42:07Z"
}`;

export function CodeTabs() {
  const [lang, setLang] = useState<Lang>("curl");
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(SAMPLES[lang]);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="grid overflow-hidden rounded-3xl border border-ink/10 bg-ink text-white shadow-[0_30px_70px_-40px_rgba(13,19,33,0.6)] lg:grid-cols-[1.35fr_1fr]">
      <div className="min-w-0 border-b border-white/10 lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
          <div role="tablist" aria-label="Language" className="flex gap-1 overflow-x-auto">
            {(Object.keys(SAMPLES) as Lang[]).map((l) => (
              <button
                key={l}
                role="tab"
                aria-selected={lang === l}
                onClick={() => setLang(l)}
                className={cn("relative rounded-lg px-3 py-1.5 text-[13px] transition-colors", lang === l ? "text-white" : "text-white/50 hover:text-white/80")}
              >
                {lang === l && <motion.span layoutId="code-tab" className="absolute inset-0 rounded-lg bg-white/10" transition={{ type: "spring", bounce: 0.15, duration: 0.4 }} />}
                <span className="relative">{l}</span>
              </button>
            ))}
          </div>
          <button onClick={copy} aria-label="Copy code" className="flex size-8 shrink-0 items-center justify-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white">
            {copied ? <CheckIcon className="size-4 text-emerald-400" /> : <CopyIcon className="size-4" />}
          </button>
        </div>
        <AnimatePresence mode="wait">
          <motion.pre
            key={lang}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2 }}
            className="min-h-[240px] overflow-x-auto p-5 font-mono text-[13px] leading-relaxed text-white/85"
          >
            <code>{SAMPLES[lang]}</code>
          </motion.pre>
        </AnimatePresence>
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-2 border-b border-white/10 px-5 py-3.5 text-[13px] text-white/50">
          <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 font-mono text-[12px] text-emerald-300">201</span>
          Response
        </div>
        <pre className="overflow-x-auto p-5 font-mono text-[13px] leading-relaxed text-[#b9c6ff]">
          <code>{RESPONSE}</code>
        </pre>
      </div>
    </div>
  );
}
