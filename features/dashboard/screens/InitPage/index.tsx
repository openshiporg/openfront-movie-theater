"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { unstable_rethrow } from "next/navigation";
import { RiLoader2Fill } from "@remixicon/react";
import { Eye, EyeOff } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { createInitialUser } from "@/features/dashboard/actions/auth";
import { Logo } from "@/features/dashboard/components/Logo";

const marker = "cinema:initial-account";
const uncertain = "We couldn’t confirm whether setup finished. Try signing in with the email and password you entered. Do not create another account. If you still cannot sign in, ask your system administrator to verify setup.";
const storageError = "Setup history is unavailable. Restore session storage and reload, or sign in if you already submitted your details.";

type ActionState = {
  message: string | null;
  recovery: boolean;
  name: string;
  email: string;
};

const initial: ActionState = { message: null, recovery: false, name: "", email: "" };
const recover = (message: string): ActionState => ({ ...initial, recovery: true, message });

export function InitPage() {
  const [showPassword, setShowPassword] = useState(false);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const dispatched = useRef(false);

  // The tab marker records uncertainty, not credentials or proof of creation.
  useEffect(() => {
    function restore() {
      try {
        if (sessionStorage.getItem(marker) !== null) {
          dispatched.current = true;
          setNotice(uncertain);
        }
      } catch {
        setNotice(storageError);
      }
      setReady(true);
    }
    restore();
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  const [state, formAction, pending] = useActionState(
    async (previous: ActionState, formData: FormData): Promise<ActionState> => {
      if (previous.recovery) return previous;
      if (dispatched.current || !ready || notice) return recover(notice ?? uncertain);
      const name = String(formData.get("name") ?? "").trim();
      const email = String(formData.get("email") ?? "").trim();
      const invalid = { name, email, message: "Enter your name, email and a password of at least 8 characters.", recovery: false };
      if (!name || !email || String(formData.get("password") ?? "").length < 8) return invalid;

      try {
        if (sessionStorage.getItem(marker) !== null) return recover(uncertain);
        sessionStorage.setItem(marker, "submitted");
        if (sessionStorage.getItem(marker) !== "submitted") return recover(storageError);
      } catch {
        return recover(storageError);
      }
      dispatched.current = true;
      try {
        const result = await createInitialUser(formData);
        if (result?.outcome === "created" && typeof result.message === "string" && result.message.trim()) {
          return recover(`Your admin account was created. ${result.message} Sign in below instead of creating another account.`);
        }
        if (result?.outcome === "invalid") {
          // Only validation before the mutation may reopen the creation form.
          sessionStorage.removeItem(marker);
          if (sessionStorage.getItem(marker) !== null) return recover(storageError);
          dispatched.current = false;
          return invalid;
        }
      } catch (error) {
        unstable_rethrow(error); // Preserve Next's successful sign-in redirect.
      }
      return recover(uncertain);
    },
    initial
  );

  useEffect(() => {
    if (!pending) return;
    const timeout = window.setTimeout(() => setNotice(uncertain), 25000);
    return () => window.clearTimeout(timeout);
  }, [pending]);

  if (!ready) return <main role="status" className="p-6"><Logo /> Checking account setup…</main>;
  if (state.recovery || notice) {
    return (
      <main className="flex min-h-svh items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-5">
          <Logo />
          <h1 className="text-lg font-semibold">Continue to sign in</h1>
          <p role="alert">{state.recovery ? state.message : notice}</p>
          <a className="block rounded-md bg-primary p-3 text-center text-primary-foreground" href="/dashboard/signin?setup=recover">Sign in</a>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <div className="flex items-center space-x-1.5">
          <Logo aria-hidden="true" />
        </div>
        <h1 className="mt-6 text-lg font-semibold text-foreground dark:text-foreground">
          Create admin account
        </h1>
        <p className="mt-2 text-sm text-muted-foreground dark:text-muted-foreground">
          Set up your admin account to get started.
        </p>

        <form action={formAction} className="mt-8 space-y-4">
          <div>
            <Label
              htmlFor="name"
              className="text-sm font-medium text-foreground dark:text-foreground"
            >
              Name
            </Label>
            <Input
              type="text"
              id="name"
              name="name"
              autoComplete="name"
              placeholder="Enter your name"
              className="mt-2 bg-muted/40"
              defaultValue={state.name}
              required
            />
          </div>
          <div>
            <Label
              htmlFor="email"
              className="text-sm font-medium text-foreground dark:text-foreground"
            >
              Email
            </Label>
            <Input
              type="email"
              id="email"
              name="email"
              autoComplete="email"
              placeholder="you@example.com"
              className="mt-2 bg-muted/40"
              defaultValue={state.email}
              required
            />
          </div>
          <div>
            <Label
              htmlFor="password"
              className="text-sm font-medium text-foreground dark:text-foreground"
            >
              Password
            </Label>
            <div className="relative mt-2">
              <Input
                type={showPassword ? "text" : "password"}
                id="password"
                name="password"
                autoComplete="new-password"
                minLength={8}
                placeholder="••••••••"
                className="pr-10 bg-muted/40"
                required
              />
              <button
                type="button"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword(!showPassword)}
                className="absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400 hover:text-gray-500"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
          <Button type="submit" className="w-full py-2 font-medium" disabled={pending}>
            {pending && <RiLoader2Fill aria-hidden="true" className="size-4 animate-spin" />}
            {pending ? "Setting up account…" : "Create account"}
          </Button>
        </form>

        {state.message && (
          <Badge
            role="alert"
            variant="destructive"
            className="hover:bg-destructive/10 bg-destructive/5 flex text-base items-start gap-2 border border-destructive/50 p-4 rounded-sm mt-4"
          >
            <div className="flex flex-col gap-1">
              <h2 className="uppercase tracking-wider font-semibold text-sm">
                Error
              </h2>
              <span className="break-all text-sm opacity-75 font-normal">
                {state.message}
              </span>
            </div>
          </Badge>
        )}
      </div>
    </main>
  );
}

export default InitPage;