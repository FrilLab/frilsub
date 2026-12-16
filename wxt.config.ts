import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  vite: () => ({ plugins: [tailwindcss()] }),
  hooks: {
    "entrypoints:resolved": (wxt, entrypoints) => {
      // Keep the #54 AI capability test harness strictly development-only so
      // standard production builds and release ZIPs exclude dev-only UI.
      const includeAiPoc =
        wxt.config.command === "serve" || process.env.FRILSUB_AI_POC === "1";
      if (includeAiPoc) return;
      for (let i = entrypoints.length - 1; i >= 0; i -= 1) {
        if (entrypoints[i]?.name === "ai-poc") {
          entrypoints.splice(i, 1);
        }
      }
    },
  },
  manifest: {
    name: "__MSG_extensionName__",
    short_name: "FrilSub",
    description: "__MSG_extensionDescription__",
    version: "1.0.2",
    minimum_chrome_version: "102",
    default_locale: "en",
    permissions: ["storage", "activeTab"],
    optional_permissions: ["webRequest"],
    optional_host_permissions: ["http://*/*", "https://*/*"],
    icons: {
      16: "/icon/16.png",
      32: "/icon/32.png",
      48: "/icon/48.png",
      128: "/icon/128.png",
    },
    action: {
      default_title: "__MSG_actionTitleOff__",
      default_icon: { 16: "/icon/off-16.png", 32: "/icon/off-32.png" },
    },
  },
});
