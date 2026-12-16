import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { PacterraMark } from "@/components/glyphs";
import { prisma } from "@/server/db";
import { resolveSession, SESSION_COOKIE } from "@/server/auth";
import { Glyph } from "@/components/glyphs";

/**
 * Platform administration environment — separate from organization
 * workspaces. Gate is server-side (platformRole), and the admin API
 * re-checks it on every call; this layout is navigation, not security.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await resolveSession(token);
  if (!session) redirect("/signin?next=/admin");
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { platformRole: true, name: true },
  });
  if (!user || user.platformRole !== "ADMIN") redirect("/command");

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 h-14 flex items-center gap-3 px-5 border-b border-[rgba(151,161,139,0.12)] bg-[rgba(11,14,9,0.92)] backdrop-blur-md">
        <PacterraMark size={24} />
        <span className="font-display text-[14px] font-semibold text-[#F5F2E8]">PACTERRA Admin</span>
        <span className="chip chip-dispute chip-dot">PLATFORM</span>
        <div className="flex-1" />
        <span className="text-[12px] text-[#97A18B] hidden sm:inline">{user.name}</span>
        <Link href="/command" className="inline-flex items-center gap-1.5 text-[12.5px] text-[#E88A5C] hover:underline">
          <Glyph name="arrow-left" size={14} /> Command Centre
        </Link>
      </header>
      <main className="px-5 lg:px-8 py-6 max-w-[1440px] w-full mx-auto">{children}</main>
    </div>
  );
}
