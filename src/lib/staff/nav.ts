import {
  ADMIN_ROLES,
  BAR_ROLES,
  DELIVERY_ADMIN_ROLES,
  FINANCE_ROLES,
  KITCHEN_ROLES,
  MENU_ROLES,
  OVERVIEW_ROLES,
  REPORT_ROLES,
  RIDER_ROLES,
  TABLE_ADMIN_ROLES,
  WAITER_ROLES,
  type StaffRole,
} from "@/lib/staff/session";

export type NavIcon =
  | "overview" | "reports" | "waiter" | "kitchen" | "bar" | "delivery" | "payments" | "summary" | "rider" | "tables" | "admin";

export type NavItem = {
  href: string;
  label: string;
  /** One line shown on the home launchpad. */
  hint: string;
  icon: NavIcon;
  /** Primary items are the role's daily work; the rest are shown as secondary tools. */
  primary: boolean;
};

const ALL: { item: NavItem; roles: StaffRole[] }[] = [
  { roles: WAITER_ROLES, item: { href: "/staff/waiter", label: "Dine-in orders", hint: "Your tables: accept, confirm, serve and close orders.", icon: "waiter", primary: true } },
  { roles: KITCHEN_ROLES, item: { href: "/staff/kitchen", label: "Kitchen", hint: "Food tickets to start, finish and hand over. Switch dishes off when they run out.", icon: "kitchen", primary: true } },
  { roles: BAR_ROLES, item: { href: "/staff/bar", label: "Bar", hint: "Drink tickets and bar stock. Alcohol orders show the age confirmation.", icon: "bar", primary: true } },
  { roles: RIDER_ROLES, item: { href: "/staff/rider", label: "My deliveries", hint: "Jobs assigned to you: accept, pick up and mark delivered.", icon: "rider", primary: true } },
  { roles: FINANCE_ROLES, item: { href: "/staff/finance", label: "Payments", hint: "Check Airtel Money, TNM Mpamba and bank payments against your statement.", icon: "payments", primary: true } },
  { roles: DELIVERY_ADMIN_ROLES, item: { href: "/staff/delivery", label: "Deliveries", hint: "Assign riders and follow every delivery.", icon: "delivery", primary: true } },
  { roles: OVERVIEW_ROLES, item: { href: "/staff/overview", label: "Overview", hint: "Live view of orders, delays, waiters, deliveries and complaints.", icon: "overview", primary: true } },
  { roles: FINANCE_ROLES, item: { href: "/staff/finance/summary", label: "Sales summary", hint: "Takings by payment method for today, this week or this month.", icon: "summary", primary: false } },
  { roles: REPORT_ROLES, item: { href: "/staff/reports", label: "Reports", hint: "Sales, best sellers, peak hours and staff performance, with CSV export.", icon: "reports", primary: false } },
  { roles: TABLE_ADMIN_ROLES, item: { href: "/staff/tables", label: "Table QR codes", hint: "Print the QR code for each table.", icon: "tables", primary: false } },
  { roles: MENU_ROLES.filter((r) => r !== "admin"), item: { href: "/staff/menu", label: "Menu", hint: "Edit the menu, or suggest changes for approval and review pending ones.", icon: "summary", primary: false } },
  { roles: ADMIN_ROLES, item: { href: "/staff/admin", label: "Administration", hint: "Menu, prices, staff accounts, delivery areas, settings and the audit log.", icon: "admin", primary: true } },
];

/** Everything this role may open, in display order. The pages still enforce access themselves. */
export function navFor(role: StaffRole): NavItem[] {
  return ALL.filter((a) => a.roles.includes(role)).map((a) => a.item);
}
