import {
  Banknote, BarChart3, Bike, ChefHat, ClipboardList, GaugeCircle, Martini, QrCode, Receipt, Settings, Truck,
  type LucideIcon,
} from "lucide-react";
import type { NavIcon } from "@/lib/staff/nav";

const ICONS: Record<NavIcon, LucideIcon> = {
  overview: GaugeCircle,
  reports: BarChart3,
  waiter: ClipboardList,
  kitchen: ChefHat,
  bar: Martini,
  delivery: Truck,
  payments: Banknote,
  summary: Receipt,
  rider: Bike,
  tables: QrCode,
  admin: Settings,
};

export function StaffNavIcon({ name, className }: { name: NavIcon; className?: string }) {
  const Icon = ICONS[name];
  return <Icon aria-hidden className={className} />;
}
