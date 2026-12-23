"use client";

import { useEffect, useState } from "react";
import { FadeIn } from "@/components/motion";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDownIcon, Loader2Icon } from "lucide-react";
import { LogoMark } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DotPattern } from "@/components/ui/dot-pattern";
import { useSession } from "@/components/session";
import { request, type Session, type SessionUser } from "@/lib/api";
import type { Organization } from "@/lib/types";
import { cn } from "@/lib/utils";

const DEFAULT_URL = process.env.NEXT_PUBLIC_RABBITMAIL_API_URL ?? "http://localhost:3001";

type Mode = "login" | "signup" | "key";

interface AuthResponse {
  token: string;
  user: SessionUser;
  organizations: { organization_id: string; name: string }[];
}

const LAST_ORG = "rabbitmail.lastOrg";

/** Where to go once signed in: on to buy the plan picked on the pricing page, else the overview. */
function nextPath() {
  const plan = new URLSearchParams(window.location.search).get("plan");
  return plan && /^[a-z]+$/.test(plan) ? `/billing?plan=${plan}` : "/overview";
}

export function AuthForm({ initialMode }: { initialMode: "login" | "signup" }) {
  const { session, ready, signIn } = useSession();
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [baseUrl, setBaseUrl] = useState(DEFAULT_URL);
  const [showUrl, setShowUrl] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [orgName, setOrgName] = useState("");
  const [email, setEmail] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (ready && session) router.replace(nextPath());
  }, [ready, session, router]);

  const url = baseUrl.trim().replace(/\/$/, "");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === "key") {
        const s: Session = { baseUrl: url, apiKey: apiKey.trim() };
        await request<Organization>(s, "/v0/organizations");
        signIn(s);
      } else {
        const anon: Session = { baseUrl: url, apiKey: "" };
        const body =
          mode === "login"
            ? { username: username.trim(), password }
            : { username: username.trim(), password, ...(orgName.trim() ? { organization_name: orgName.trim() } : {}), ...(email.trim() ? { email: email.trim() } : {}) };
        const r = await request<AuthResponse>(anon, mode === "login" ? "/auth/login" : "/auth/signup", { method: "POST", body });
        let last: string | null = null;
        try {
          last = localStorage.getItem(LAST_ORG);
        } catch {
          /* ignore */
        }
        const orgId = r.organizations.find((o) => o.organization_id === last)?.organization_id ?? r.organizations[0]?.organization_id ?? null;
        signIn({ baseUrl: url, apiKey: r.token, orgId, user: r.user });
      }
      router.replace(nextPath());
    } catch (err) {
      setError(
        err instanceof TypeError
          ? `Couldn't reach ${url}. Check the API URL and that the server is running.`
          : err instanceof Error
            ? err.message
            : String(err),
      );
    } finally {
      setBusy(false);
    }
  }

  const title = mode === "signup" ? "Create your account" : "Sign in to RabbitMail";
  const description =
    mode === "signup"
      ? "You get your own organization. Invite teammates from Settings once you're in."
      : mode === "key"
        ? "Use an organization API key. Keys stay in this browser and are sent only to the API URL."
        : "Use your username and password.";

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <DotPattern className={cn("text-border [mask-image:radial-gradient(520px_circle_at_center,white,transparent)]")} />
      <FadeIn y={10} className="relative w-full max-w-md">
      <Card className="relative w-full">
        <CardHeader className="space-y-3">
          <LogoMark adaptive className="animate-float size-10 rounded-[11px]" />
          <div className="space-y-1">
            <CardTitle className="font-heading text-2xl font-bold tracking-[-0.03em]">{title}</CardTitle>
            <CardDescription>{description}</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            {mode === "key" ? (
              <div className="space-y-1.5">
                <Label htmlFor="api-key">API key</Label>
                <Input id="api-key" type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="rm_..." required className="font-mono text-sm" />
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="username">Username</Label>
                  <Input id="username" autoComplete="username" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="password">Password</Label>
                  <Input
                    id="password"
                    type="password"
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    minLength={mode === "signup" ? 8 : undefined}
                    required
                  />
                  {mode === "signup" ? <p className="text-xs text-muted-foreground">At least 8 characters.</p> : null}
                </div>
                {mode === "signup" ? (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="org">Organization name</Label>
                      <Input id="org" value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="Acme" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="email">Email (optional)</Label>
                      <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
                      <p className="text-xs text-muted-foreground">Used as your organization&apos;s main email for alerts.</p>
                    </div>
                  </>
                ) : null}
              </>
            )}

            {showUrl ? (
              <div className="space-y-1.5">
                <Label htmlFor="api-url">API URL</Label>
                <Input id="api-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} required className="font-mono text-sm" />
              </div>
            ) : null}

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}

            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : null}
              {mode === "signup" ? "Create account" : "Sign in"}
            </Button>
          </form>

          <div className="mt-5 space-y-2 text-center text-sm text-muted-foreground">
            {mode === "login" ? (
              <p>
                New here?{" "}
                <Link href="/signup" className="font-medium text-foreground underline-offset-4 hover:underline">
                  Create an account
                </Link>
              </p>
            ) : mode === "signup" ? (
              <p>
                Have an account?{" "}
                <Link href="/login" className="font-medium text-foreground underline-offset-4 hover:underline">
                  Sign in
                </Link>
              </p>
            ) : null}
            <div className="flex items-center justify-center gap-3 text-xs">
              <button type="button" className="underline-offset-4 hover:text-foreground hover:underline" onClick={() => (setError(null), setMode(mode === "key" ? "login" : "key"))}>
                {mode === "key" ? "Use username and password" : "Use an API key instead"}
              </button>
              <span aria-hidden>·</span>
              <button type="button" className="inline-flex items-center gap-1 underline-offset-4 hover:text-foreground hover:underline" onClick={() => setShowUrl((v) => !v)}>
                API URL <ChevronDownIcon className={cn("size-3 transition-transform", showUrl && "rotate-180")} />
              </button>
            </div>
          </div>
        </CardContent>
      </Card>
      </FadeIn>
    </div>
  );
}
