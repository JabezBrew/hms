import fs from "node:fs"
import path from "path"
import { execSync } from "node:child_process"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { visualizer } from "rollup-plugin-visualizer"
import publicControlStyles from "./src/components/ui/public-control-styles.js"
import { precompress } from "./scripts/precompress.mjs"
import { swPrecache } from "./scripts/sw-precache.mjs"
import { createPrivateProxyLogger } from "./scripts/private-proxy-logger.mjs"

function readGitValue(command, fallback = null) {
  try {
    return execSync(command, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || fallback
  } catch {
    return fallback
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const analyze = mode === "analyze" || process.env.ANALYZE === "true"
  const packageJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8"))
  const releaseCommit = process.env.HMS_BUILD_SHA
  if (releaseCommit && (releaseCommit.length !== 40 || !/^[a-f0-9]{40}$/.test(releaseCommit))) {
    throw new Error("HMS_BUILD_SHA must be a full lowercase Git commit SHA")
  }
  const buildInfo = {
    version: packageJson.version,
    commit:
      releaseCommit || process.env.VERCEL_GIT_COMMIT_SHA ||
      readGitValue("git rev-parse HEAD"),
    branch: releaseCommit ? null :
      process.env.VERCEL_GIT_COMMIT_REF ||
      readGitValue("git rev-parse --abbrev-ref HEAD"),
    builtAt: new Date().toISOString(),
    mode,
  }

  return {
    customLogger: createPrivateProxyLogger(),
    define: {
      "globalThis.__HMS_STATIC_BUILD_INFO__": JSON.stringify(buildInfo),
    },
    plugins: [
      {
        name: "ossal-shell-logo",
        transformIndexHtml(html) {
          const logo = fs.readFileSync(path.resolve(__dirname, "src/assets/ossal-logo.svg"), "utf8")
          return html.replace("<!--__OSSAL_LOGO__-->", () => logo)
        },
      },
      {
        name: "hms-build-provenance",
        generateBundle() {
          this.emitFile({
            type: "asset",
            fileName: "build-info.json",
            source: JSON.stringify(buildInfo) + "\n",
          })
        },
      },
      {
        name: "hms-public-control-styles",
        apply: "build",
        load(id) {
          if (id === path.resolve(__dirname, "src/components/ui/public-control-styles.js")) {
            return `export default ${JSON.stringify(publicControlStyles)}`
          }
          if (id === path.resolve(__dirname, "src/index.css")) {
            // The public entry uses only the resolved button combinations.
            // All variants remain available in the workspace stylesheet.
            const classes = [...new Set(Object.values(publicControlStyles).join(" ").split(/\s+/))]
            return fs.readFileSync(id, "utf8").replace(
              '@source "./components/ui/button-variants.js";',
              `@source inline(${JSON.stringify(classes.join(" "))});`,
            )
          }
        },
      },
      swPrecache(buildInfo, {
        module: path.resolve(__dirname, "src/startup.js"),
        fonts: ["/assets/TimelessSans-GroteskRegular.woff2", "/assets/TimelessSans-GroteskMedium.woff2"],
      }),
      precompress(),
      react(),
      tailwindcss(),
      ...(analyze
        ? [
            visualizer({
              filename: "dist/stats.html",
              template: "treemap",
              gzipSize: true,
              brotliSize: true,
              open: false,
            }),
          ]
        : []),
    ],
    build: {
      modulePreload: {
        resolveDependencies(filename, dependencies, { hostType }) {
          // Queue the generated client, shell and requested route before
          // dozens of nested shell imports can fill a slow connection.
          // The module loader follows the shell's static imports itself.
          if (hostType === "js" && /^assets\/(AuthenticatedApp|client)-[\w-]+\.js$/.test(filename)) {
            return [filename]
          }
          return dependencies
        },
      },
      rollupOptions: {
        output: {
          // Share the React runtime, and let Rollup place optional Radix
          // primitives with the routes that actually import them.
          manualChunks(id) {
            // Keep public deployment checks out of the deferred session
            // transport. Login only needs the current Hospital Edge flag.
            if (id === "\0vite/preload-helper.js" || id.endsWith("/src/lib/api/v2/runtime.js")
              || id.endsWith("/src/lib/hospital-edge.js")) return "public-runtime"
            if (id.endsWith("/src/lib/api/v2/session.js")) return "session-transport"
            if (!id.includes("node_modules")) return undefined
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "vendor-core"
            if (id.includes("react-router")) return "vendor-router"
            if (id.includes("@tanstack/react-query") || id.includes("@tanstack/query-core")) return "vendor-query"
            // These UI utilities and toasts load together with the session
            // runtime. Keep its stylesheet within the first six deferred files.
            if (
              id.includes("sonner") ||
              id.includes("clsx") ||
              id.includes("tailwind-merge") ||
              id.includes("class-variance-authority")
            ) return "vendor-ui-utils"
            if (id.includes("zrender")) return "vendor-zrender"
            if (id.includes("echarts")) return "vendor-echarts"
            if (id.includes("@dnd-kit")) return "vendor-dnd"
            if (id.includes("date-fns")) return "vendor-date"
            if (id.includes("react-hook-form") || id.includes("@hookform/resolvers") || id.includes("zod")) return "vendor-form"
            if (id.includes("react-day-picker")) return "vendor-day-picker"
            if (id.includes("react-resizable-panels")) return "vendor-panels"
            if (id.includes("lodash")) return "vendor-lodash"
            return undefined
          },
        },
      },
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    optimizeDeps: {
      exclude: ["lucide-react", "lucide-react/dist/esm/icons"],
    },
    server: {
      proxy: {
        "/api/v2/realtime/ws": {
          target: process.env.VITE_V2_API_PROXY_TARGET || "http://localhost:8080",
          ws: true,
        },
        "/api/v2": {
          target: process.env.VITE_V2_API_PROXY_TARGET || "http://localhost:8080",
          changeOrigin: true,
        },
        "/api": {
          target: "http://localhost:8000",
          changeOrigin: true,
        },
      },
    },
    preview: {
      proxy: {
        "/api/v2/realtime/ws": {
          target: process.env.VITE_V2_API_PROXY_TARGET || "http://localhost:8080",
          ws: true,
        },
        "/api/v2": {
          target: process.env.VITE_V2_API_PROXY_TARGET || "http://localhost:8080",
          changeOrigin: true,
        },
        "/api": {
          target: "http://localhost:8000",
          changeOrigin: true,
        },
      },
    },
  }
})
