import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.printsetu.shop",
  appName: "Setu Shop",
  webDir: "www",
  server: {
    cleartext: false,
  },
  android: {
    backgroundColor: "#0b1220",
    allowMixedContent: false,
  },
  plugins: {
    CapacitorHttp: { enabled: true },
  },
};

export default config;
