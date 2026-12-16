import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: "__MSG_extensionName__",
    short_name: "FrilSub",
    description: "__MSG_extensionDescription__",
    version: "1.0.2",
    minimum_chrome_version: "102",
    default_locale: "en",
    permissions: ["storage", "activeTab"],
    optional_permissions: ["webRequest", "scripting"],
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
