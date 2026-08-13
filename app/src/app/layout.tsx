import type { Metadata, Viewport } from "next";
import "./globals.css";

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

/**
 * Záchranná brzda živých aktualizací.
 * Běží dřív než kód appky a je schválně mimo něj: rozbitá aktualizace by
 * appku nespustila, takže by se neměl kdo vrátit zpět a telefon by zůstal
 * u bílé obrazovky. Značku `booting` maže appka po naběhnutí; když je po deseti
 * vteřinách pořád tam, nasadí se zpátky verze zabalená v APK.
 */
const rescueScript = `try{
if(localStorage.getItem("amphetamine:ota:booting")){
  setTimeout(function(){
    try{
      if(window.__mwBooted) return;
      var w=window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.WebView;
      if(!w) return;
      localStorage.removeItem("amphetamine:ota:booting");
      localStorage.removeItem("amphetamine:ota:current");
      localStorage.removeItem("amphetamine:ota:pending");
      w.setServerBasePath({path:""});
      w.persistServerBasePath();
      setTimeout(function(){ window.location.reload(); }, 400);
    }catch(e){}
  },10000);
}
}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="cs" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: rescueScript }} />
      </head>
      <body className="min-h-screen bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
