import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { type ReactNode } from "react";

import appCss from "../styles.css?url";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="atmosphere-vignette pointer-events-none absolute inset-0" />
      <div className="glass-sheet pointer-events-auto w-full max-w-md rounded-3xl border border-border/60 p-8 shadow-2xl relative overflow-hidden text-center z-10">
        <h1 className="text-7xl font-bold text-foreground font-mono">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground font-mono uppercase tracking-widest">Signal Lost</h2>
        <p className="mt-2 text-sm text-muted-foreground font-mono">
          The requested coordinate does not exist.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="glass-fab px-6 py-2 text-sm font-medium text-foreground hover:text-primary transition-colors inline-block"
          >
            RETURN TO BASE
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  console.error(error);
  const router = useRouter();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="atmosphere-vignette pointer-events-none absolute inset-0" />
      <div className="glass-sheet pointer-events-auto w-full max-w-md rounded-3xl border border-border/60 p-8 shadow-2xl relative overflow-hidden text-center z-10">
        <h1 className="text-xl font-bold tracking-tight text-foreground uppercase tracking-widest font-mono">
          System Crash
        </h1>
        <p className="mt-2 text-sm text-muted-foreground font-mono">
          Something went wrong on our end.
        </p>
        
        <div className="mt-4 p-4 bg-foreground/5 rounded-xl border border-border/50 text-left overflow-auto max-h-48 text-xs font-mono text-destructive">
          <p className="font-bold">{error.name}: {error.message}</p>
          <pre className="mt-2 text-[10px] whitespace-pre-wrap">{error.stack}</pre>
        </div>

        <div className="mt-6 flex flex-wrap justify-center gap-4">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="glass-fab px-6 py-2 text-sm font-medium text-foreground hover:text-primary transition-colors"
          >
            REBOOT
          </button>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Nimbus" },
      {
        name: "description",
        content: "Open-source weather forecasts rendered on a 2D map and 3D CesiumJS globe.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Almendra:ital,wght@0,400;0,700;1,400;1,700&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&display=swap",
      },
      { rel: "stylesheet", href: "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" },
      { rel: "icon", href: "/nimbus.png", type: "image/png" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
      <Outlet />
    </QueryClientProvider>
  );
}
