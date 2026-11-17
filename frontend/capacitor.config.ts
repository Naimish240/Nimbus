import type { CapacitorConfig } from "@capacitor/cli";

// A build handed to anyone else must talk to the server over HTTPS only:
//   CAP_RELEASE=1 npx cap sync android
// restricts navigation to the server host and turns cleartext off. Without it the app keeps the
// permissive settings used for testing against a LAN server (http://192.168.x.x).
const release = process.env["CAP_RELEASE"] === "1";
const serverHost = (process.env["VITE_API_URL"] ?? "https://nimbus-server.wayhike.com")
  .replace(/^https?:\/\//, "")
  .replace(/[:/].*$/, "");

const config: CapacitorConfig = {
  appId: "com.naimish.nimbus.app",
  appName: "nimbus",
  webDir: "dist",
  server: release
    ? { androidScheme: "https", cleartext: false, allowNavigation: [serverHost] }
    : { androidScheme: "http", cleartext: true, allowNavigation: ["*"] },
  plugins: {
    // Android 15+ draws apps edge to edge, behind the status and navigation bars. Without
    // viewport-fit=cover in index.html, "native" fits the page between the bars on every WebView
    // version; the bars show the window background (styles.xml) with light icons.
    SystemBars: {
      insetsHandling: "native",
      initialViewportFitValueHint: "auto",
      style: "DARK",
    },
    CapacitorHttp: {
      enabled: true,
    },
  },
};

export default config;
