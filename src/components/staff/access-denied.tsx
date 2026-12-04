import Link from "next/link";
import { Button } from "@/components/ui/button";

export function AccessDenied({ reason }: { reason: "signed-out" | "wrong-role" }) {
  return (
    <main className="mx-auto max-w-md px-4 py-16 text-center">
      {reason === "signed-out" ? (
        <>
          <h1 className="text-2xl font-semibold">Please sign in</h1>
          <p className="mt-2 text-muted-foreground">Your staff session has ended or this account is not active.</p>
          <Button asChild className="mt-6"><Link href="/staff/login">Staff sign in</Link></Button>
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold">You can’t open this page</h1>
          <p role="alert" className="mt-2 text-muted-foreground">Your role does not have access to it.</p>
          <Button asChild className="mt-6"><Link href="/staff">Back to staff home</Link></Button>
        </>
      )}
    </main>
  );
}
