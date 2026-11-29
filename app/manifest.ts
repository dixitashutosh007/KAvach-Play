import type { MetadataRoute } from "next";

/**
 * Web app manifest: the installed app tile shows "Play" + the KAvach logo
 * (public/icons/*, generated from public/kavach-logo.png).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "KAvach Play",
    short_name: "Play",
    description: "KAvach Cricket Club — matches, availability, dues and club life.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#F6F7F9",
    theme_color: "#A30F2D",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
