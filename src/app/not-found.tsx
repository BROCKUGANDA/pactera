import Link from "next/link";
import { Panel } from "@/components/ui";

export default function NotFound() {
  return (
    <main className="min-h-[60vh] flex items-center justify-center p-6">
      <Panel title="Page not found" className="w-[min(92vw,520px)]">
        <p className="text-[13px] text-[#C8CCBB] mb-4">
          The route you requested does not exist in this workspace. Check the address, or return to the Command Centre.
        </p>
        <Link href="/command" className="text-[#E88A5C] hover:underline text-[13px] font-medium">
          Go to Command Centre
        </Link>
      </Panel>
    </main>
  );
}
