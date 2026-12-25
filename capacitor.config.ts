import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "in.dynora.app",
  appName: "Dynora",
  webDir: "dist",
  android: { allowMixedContent: false },
};

export default config;
