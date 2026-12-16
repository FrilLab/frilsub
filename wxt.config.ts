import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  vite: () => ({ plugins: [tailwindcss()] }),
  hooks: {
    "entrypoints:resolved": (wxt, entrypoints) => {
      // Keep dev-only spike harnesses (#54 ai-poc, #70 stt-poc) strictly
      // non-shipping so standard `pnpm build` and `pnpm zip` exclude them.
      const isServe = wxt.config.command === "serve";
      const includeAiPoc = isServe || process.env.FRILSUB_AI_POC === "1";
      const includeSttPoc = isServe || process.env.FRILSUB_STT_POC === "1";
      for (let i = entrypoints.length - 1; i >= 0; i -= 1) {
        const name = entrypoints[i]?.name;
        if (
          (name === "ai-poc" && !includeAiPoc) ||
          (name === "stt-poc" && !includeSttPoc)
        ) {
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
