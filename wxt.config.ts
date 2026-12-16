import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

// Use the same flags for page inclusion and popup entry links.
function getPocFlags(command: "serve" | "build") {
  return {
    ai: command === "serve" || process.env.FRILSUB_AI_POC === "1",
    stt: command === "serve" || process.env.FRILSUB_STT_POC === "1",
  };
}

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  vite: ({ command }) => {
    const { ai, stt } = getPocFlags(command);
    return {
      plugins: [tailwindcss()],
      define: {
        __FRILSUB_AI_POC__: JSON.stringify(ai),
        __FRILSUB_STT_POC__: JSON.stringify(stt),
      },
    };
  },
  hooks: {
    "entrypoints:resolved": (wxt, entrypoints) => {
      // Keep dev-only spike harnesses (#54 ai-poc, #70 stt-poc) strictly
      // non-shipping so standard `pnpm build` and `pnpm zip` exclude them.
      const { ai: includeAiPoc, stt: includeSttPoc } = getPocFlags(
        wxt.config.command,
      );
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
