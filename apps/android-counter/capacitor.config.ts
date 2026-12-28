import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.printsetu.counter",
  appName: "PrintSetu Counter",
  webDir: "www",
  android: {
    backgroundColor: "#0f172a",
    allowMixedContent: false,
  },
  plugins: {
    CapacitorHttp: { enabled: true },
  },
};

export default config;
