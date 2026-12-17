import type { Metadata, Viewport } from "next";
import "./globals.css";
import { RESCUE_SCRIPT } from "@/lib/live-update";

export const metadata: Metadata = {
  title: "Amphetamine Remote",
  description: "Ovládání Claude a Antigravity na počítači z telefonu.",
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  themeColor: "#09090B",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  // Obsah až do rohů — na Androidu 15+ se kreslí edge-to-edge.
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="cs" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: RESCUE_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
