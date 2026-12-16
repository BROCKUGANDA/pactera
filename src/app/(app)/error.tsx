"use client";

import { ErrorNote, Button } from "@/components/ui";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex flex-col gap-4">
      <ErrorNote message="This workspace surface failed to load" detail={error.message} />
      <div>
        <Button onClick={reset}>Try again</Button>
      </div>
    </div>
  );
}
