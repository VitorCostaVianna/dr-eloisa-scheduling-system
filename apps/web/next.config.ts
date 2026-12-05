import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Telas do paciente: nada da URL delas sai como Referer (spec 10.4, CA-3.21).
  headers() {
    return Promise.resolve(
      ["/agendar", "/cancelar"].map((source) => ({
        source,
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      })),
    );
  },
};

export default nextConfig;
