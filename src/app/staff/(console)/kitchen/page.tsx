import type { Metadata } from "next";
import { AccessDenied } from "@/components/staff/access-denied";
import { StationBoard } from "@/components/staff/station-board";
import { KITCHEN_ROLES, checkStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Kitchen board" };

export default async function KitchenPage() {
  const access = await checkStaff(KITCHEN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  return <StationBoard station="kitchen" />;
}
