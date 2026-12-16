import { Skeleton } from "@/components/ui";

export default function AppLoading() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <Skeleton h={44} />
      <Skeleton h={120} />
      <Skeleton h={200} />
      <Skeleton h={160} />
    </div>
  );
}
