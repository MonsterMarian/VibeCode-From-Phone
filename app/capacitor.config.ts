import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Nativní obal. `webDir` je statický export z `next build`.
 *
 * Na rozdíl od běžné Capacitor appky tahle není offline — celý smysl je
 * mluvit s agentem na počítači. Adresa se ukládá při párování, takže tady
 * žádný `server.url` není: appka si ji zjistí sama za běhu.
 */
const config: CapacitorConfig = {
  appId: "cz.amphetamine.remote",
  appName: "Amphetamine Remote",
  webDir: "out",
  android: {
    backgroundColor: "#09090B",
    // Agent na místní síti jede po HTTP. Android 9+ čistý HTTP jinak
    // zablokuje a appka by se k němu vůbec nedovolala. Přes Tailscale je
    // spojení stejně šifrované WireGuardem, na LAN ho chrání token.
    allowMixedContent: true,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 400,
      launchAutoHide: true,
      backgroundColor: "#09090B",
      showSpinner: false,
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#09090B",
    },
    // Android 15+ kreslí edge-to-edge; Capacitor pak dodá --safe-area-inset-*,
    // na které sahá globals.css.
    SystemBars: {
      insetsHandling: "css",
    },
  },
};

export default config;
