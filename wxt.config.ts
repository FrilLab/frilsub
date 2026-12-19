import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

function stripRemoteOnnxCdnPlugin() {
  return {
    name: "frilsub-strip-remote-onnx-cdn",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      // Remove Transformers.js's unused jsDelivr CDN wasmPaths fallback so
      // ONNX Runtime Web exclusively uses the Vite-bundled local WASM asset
      // and zero CDN URLs exist anywhere in the built extension or ZIP.
      if (
        id.includes("@huggingface/transformers") &&
        code.includes("cdn.jsdelivr.net")
      ) {
        return {
          code: code.replace(
            /const wasmPathPrefix = `https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@\$\{[^}]+\}\/dist\/`;[\s\S]*?ONNX_ENV\.wasm\.wasmPaths = \{[\s\S]*?\};/,
            "// Remote jsDelivr wasmPaths disabled by FrilSub MV3 local-only build.",
          ),
          map: null,
        };
      }
      return null;
    },
  };
}

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  vite: () => ({
    plugins: [tailwindcss(), stripRemoteOnnxCdnPlugin()],
    worker: {
      format: "es",
      plugins: () => [stripRemoteOnnxCdnPlugin()],
    },
  }),
  manifest: {
    name: "__MSG_extensionName__",
    short_name: "FrilSub",
    description: "__MSG_extensionDescription__",
    version: "1.0.2",
    minimum_chrome_version: "102",
    default_locale: "en",
    // `offscreen` runs subtitle jobs without a tab on Chrome 116 and later.
    permissions: ["storage", "activeTab", "offscreen"],
    optional_permissions: ["webRequest", "scripting", "tabCapture"],
    optional_host_permissions: ["http://*/*", "https://*/*"],
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    },
    // Isolates extension pages so speech recognition can use several threads.
    // These are not permissions and do not affect websites.
    cross_origin_embedder_policy: { value: "require-corp" },
    cross_origin_opener_policy: { value: "same-origin" },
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
