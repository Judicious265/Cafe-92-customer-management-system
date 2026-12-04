import { AccessDenied } from "@/components/staff/access-denied";
import { StaffHeader } from "@/components/staff/staff-header";
import { checkStaff } from "@/lib/staff/session";

export default async function ConsoleLayout({ children }: LayoutProps<"/staff">) {
  const access = await checkStaff();
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  return (
    <>
      <StaffHeader staff={access.staff} />
      <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">{children}</div>
    </>
  );
}
