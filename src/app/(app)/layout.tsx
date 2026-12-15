import type { ReactNode } from "react";
import { AppShell } from "@/components/shell";

// Authenticated application shell — nav rail, header with notification centre,
// ⌘K command palette, keyboard shortcuts and the toast host for every module.
export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
