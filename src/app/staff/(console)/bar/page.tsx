import type { Metadata } from "next";
import { AccessDenied } from "@/components/staff/access-denied";
import { StationBoard } from "@/components/staff/station-board";
import { BAR_ROLES, checkStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Bar board" };

export default async function BarPage() {
  const access = await checkStaff(BAR_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  return <StationBoard station="bar" />;
}
