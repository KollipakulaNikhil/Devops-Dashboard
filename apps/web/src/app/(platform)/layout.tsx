import { Suspense } from "react";
import { AuthGate } from "@/components/auth";
import { Shell } from "@/components/shell";
import { FullPageSpinner } from "@/components/loading";

// The platform UI is client-rendered behind a session check. The Suspense
// boundary gives Cache Components a static shell for direct page loads;
// loading.tsx covers client navigations between pages in this group.
export default function PlatformLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<FullPageSpinner />}>
      <AuthGate>
        <Shell>{children}</Shell>
      </AuthGate>
    </Suspense>
  );
}
