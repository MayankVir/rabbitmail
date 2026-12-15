"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2Icon, RabbitIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DotPattern } from "@/components/ui/dot-pattern";
import { useSession } from "@/components/session";
import { request } from "@/lib/api";
import type { Organization } from "@/lib/types";
import { cn } from "@/lib/utils";

const DEFAULT_URL = process.env.NEXT_PUBLIC_RABBITMAIL_API_URL ?? "http://localhost:3001";

export default function LoginPage() {
  const { session, ready, signIn } = useSession();
  const router = useRouter();
  const [baseUrl, setBaseUrl] = useState(DEFAULT_URL);
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (ready && session) router.replace("/overview");
  }, [ready, session, router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const s = { baseUrl: baseUrl.trim().replace(/\/$/, ""), apiKey: apiKey.trim() };
    try {
      await request<Organization>(s, "/v0/organizations");
      signIn(s);
      router.replace("/overview");
    } catch (err) {
      setError(
        err instanceof TypeError
          ? `Couldn't reach ${s.baseUrl}. Check the API URL and that the server is running.`
          : err instanceof Error
            ? err.message
            : String(err),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <DotPattern className={cn("text-border [mask-image:radial-gradient(520px_circle_at_center,white,transparent)]")} />
      <Card className="relative w-full max-w-md">
        <CardHeader className="space-y-3">
          <span className="flex size-9 items-center justify-center rounded-lg bg-brand text-brand-foreground">
            <RabbitIcon className="size-5" />
          </span>
          <div className="space-y-1">
            <CardTitle className="font-mono text-lg">Sign in to RabbitMail</CardTitle>
            <CardDescription>Use an organization API key. Keys stay in this browser and are sent only to the API URL below.</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="api-url">API URL</Label>
              <Input id="api-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com" required className="font-mono text-sm" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="api-key">API key</Label>
              <Input
                id="api-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="rm_..."
                required
                className="font-mono text-sm"
                aria-invalid={!!error}
                aria-describedby={error ? "login-error" : "login-help"}
              />
              {error ? (
                <p id="login-error" className="text-sm text-destructive">
                  {error}
                </p>
              ) : (
                <p id="login-help" className="text-xs text-muted-foreground">
                  Running locally? <code className="font-mono">npm run dev</code> prints a key and saves it in <code className="font-mono">.rabbitmail/local.json</code>.
                </p>
              )}
            </div>
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : null}
              Sign in
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
