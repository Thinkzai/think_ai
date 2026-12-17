import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // Dev-only: forward relative /api and Socket.IO calls to the backend so code
  // using fetch('/api/...') works on any Vite port. Production builds call the
  // absolute VITE_API_BASE_URL instead.
  const backend = env.VITE_DEV_BACKEND_URL || env.VITE_PROXY_TARGET || "http://localhost:5000";

  return {
    plugins: [react()],
    server: {
      proxy: {
        "/api": { target: backend, changeOrigin: true },
        "/socket.io": { target: backend, changeOrigin: true, ws: true },
      },
    },
    test: {
      environment: "jsdom",
      globals: true,
      include: ["src/tests/**/*.test.{js,jsx}"],
      setupFiles: ["./src/tests/setup.js"],
    },
  };
});
