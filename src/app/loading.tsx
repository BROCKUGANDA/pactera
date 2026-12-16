import { Skeleton } from "@/components/ui";

export default function Loading() {
  return (
    <main className="p-6 flex flex-col gap-4" aria-busy="true">
      <Skeleton h={44} />
      <Skeleton h={120} />
      <Skeleton h={200} />
    </main>
  );
}
