import { Suspense } from "react";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { TableBanner } from "@/components/site/table-banner";
import { getSiteSettings } from "@/lib/data/public";
import { themeToCss } from "@/lib/theme";

export default async function SiteLayout({ children }: LayoutProps<"/">) {
  const settings = await getSiteSettings();
  const css = themeToCss(settings.theme); // only validated #rrggbb values are emitted

  return (
    <>
      {css && <style>{css}</style>}
      <SiteHeader name={settings.restaurantInfo.name ?? "Cafe 92"} />
      <Suspense fallback={null}><TableBanner /></Suspense>
      <div className="flex-1 pb-20 sm:pb-0">{children}</div>
      <SiteFooter settings={settings} />
    </>
  );
}
