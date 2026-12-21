import Link from "next/link";
import { getCurrentCustomer } from "@/lib/auth/session";

const LINK = "inline-flex max-w-32 items-center truncate rounded-lg px-3 py-2 text-sm font-medium hover:bg-muted sm:max-w-none";

export function SignInLink() {
  return (
    <Link href="/login" className={LINK}>
      Sign in
    </Link>
  );
}

/** Streams in behind Suspense because it reads the session cookie. */
export async function AuthNav() {
  const me = await getCurrentCustomer();
  const name = me ? me.preferred_name || me.nickname : null;
  if (!name) return <SignInLink />;
  return (
    <Link href="/account" className={`${LINK} bg-muted`}>
      {name}
    </Link>
  );
}
