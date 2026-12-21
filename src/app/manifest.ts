import type { MetadataRoute } from "next";

/** Lets staff and customers add Cafe 92 to a phone's home screen so it opens like an app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Cafe 92",
    short_name: "Cafe 92",
    description: "Order food and drinks at Cafe 92, dine-in or delivered across Lilongwe.",
    start_url: "/",
    display: "standalone",
    background_color: "#fbf8f4",
    theme_color: "#8e1b2c",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
