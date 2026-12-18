import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { Smartphone } from "lucide-react";

import { Spinner } from "~/components/ui/spinner";

export function DeviceLoadingView(props: {
  readonly name: string;
  readonly description?: string;
  readonly badge?: ReactNode;
  readonly stage: "opening" | "stream";
  readonly message: string;
  readonly error?: boolean;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <div
      role={props.error ? "alert" : "status"}
      className="flex size-full items-center justify-center bg-transparent px-6 py-10"
    >
      <div className="pmx-artifact-card flex w-full max-w-xs flex-col items-center gap-3.5 rounded-2xl px-6 py-7 text-center">
        <div className="relative grid size-14 place-items-center rounded-2xl border border-primary/25 bg-primary/10 text-primary">
          <Smartphone className="size-6" />
          {!props.error ? (
            <span
              aria-hidden
              className="absolute -right-1 -bottom-1 size-3 rounded-full border-2 border-card bg-primary motion-safe:animate-pulse"
            />
          ) : null}
        </div>
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <p className="text-sm font-semibold text-foreground">{props.name}</p>
            {props.badge}
          </div>
          {props.description ? (
            <p className="text-xs text-muted-foreground">{props.description}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {!props.error ? <Spinner size="xs" /> : null}
          <span>{props.message}</span>
        </div>
        {props.children}
        {!props.error ? (
          <div
            className="flex w-28 gap-1.5 pt-0.5"
            aria-label={
              props.stage === "opening"
                ? gt("Step 1 of 2: open device")
                : gt("Step 2 of 2: connect video")
            }
          >
            <span className="h-1 flex-1 rounded-full bg-primary/80" />
            <span
              className={`h-1 flex-1 rounded-full ${props.stage === "stream" ? "bg-primary/80" : "bg-muted"}`}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
