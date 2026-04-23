"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

const ScrollArea = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & {
    viewportRef?: React.Ref<HTMLDivElement>;
  }
>(function ScrollArea({ className, children, viewportRef, ...props }, ref) {
  return (
    <div
      ref={ref}
      data-slot="scroll-area"
      className={cn("relative overflow-hidden", className)}
      {...props}
    >
      <div
        ref={viewportRef}
        data-slot="scroll-area-viewport"
        className="h-full w-full overflow-x-hidden overflow-y-auto overscroll-contain rounded-[inherit]"
      >
        {children}
      </div>
    </div>
  );
});

function ScrollBar() {
  return null;
}

export { ScrollArea, ScrollBar };
