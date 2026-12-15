import { AuthForm } from "@/components/auth-form";

export const metadata = { title: "Register" };

export default function SignUpPage() {
  return <AuthForm mode="signup" />;
}
