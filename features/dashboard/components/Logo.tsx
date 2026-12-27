import { Film } from "lucide-react";
import { cn } from "@/lib/utils";

export function LogoIcon({ className }: { className?: string }) {
  return <Film className={cn("size-5", className)} role="img" aria-label="Movie Theater" />;
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-xl font-bold tracking-tight", className)}
      style={{ fontFamily: "system-ui, sans-serif" }}>
      <Film className="size-5" aria-hidden="true" />
      Movie Theater
    </span>
  );
}
