import Image, { type ImageProps } from "next/image";

function isOptimisable(src: string): boolean {
  if (src.startsWith("/")) return true;
  try {
    const supa = process.env.NEXT_PUBLIC_SUPABASE_URL;
    return Boolean(supa) && new URL(src).hostname === new URL(supa!).hostname;
  } catch {
    return false;
  }
}

/** next/image for Supabase-hosted or local photos; falls back to unoptimised for any other admin-entered URL. */
export function MediaImage(props: ImageProps) {
  const src = typeof props.src === "string" ? props.src : "";
  // eslint-disable-next-line jsx-a11y/alt-text -- alt is passed through props
  return <Image {...props} unoptimized={props.unoptimized ?? !isOptimisable(src)} />;
}
