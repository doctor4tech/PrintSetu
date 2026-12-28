import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.printsetu.counter",
  appName: "PrintSetu Counter",
  webDir: "www",
  server: {
    // Required for local Wi-Fi shops connecting to a LAN PrintSetu Agent over HTTP (e.g. http://192.168.1.50:4780).
    // Remote cloud mode should always use HTTPS.
    cleartext: true,
  },
  android: {
    backgroundColor: "#0f172a",
    allowMixedContent: false,
  },
  plugins: {
    CapacitorHttp: { enabled: true },
  },
};

export default config;
