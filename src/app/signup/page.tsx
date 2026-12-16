import { Suspense } from "react";
import { AuthForm } from "@/components/auth-form";

export const metadata = { title: "Register" };

export default function SignUpPage() {
  return (
    <Suspense fallback={null}>
      <AuthForm mode="signup" />
    </Suspense>
  );
}
