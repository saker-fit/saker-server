import type { Metadata } from "next";

import ResetPasswordView from "@/app/auth/reset-password/reset-password-view";

export const metadata: Metadata = {
  title: "Reset Password",
  description: "Reset your Saker account password.",
  robots: {
    index: false,
    follow: false,
  },
};

export default function ResetPasswordPage() {
  return <ResetPasswordView />;
}
