import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/sonner";
import { Outlet, Link, createRootRouteWithContext, useRouter } from "@tanstack/react-router";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="atmosphere-vignette pointer-events-none absolute inset-0" />
      <div className="glass-sheet pointer-events-auto w-full max-w-md rounded-3xl border border-border/60 p-8 shadow-2xl relative overflow-hidden text-center z-10">
        <h1 className="text-7xl font-bold text-foreground font-mono">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground font-mono uppercase tracking-widest">
          Signal Lost
        </h2>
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
          <p className="font-bold">
            {error.name}: {error.message}
          </p>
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
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      <Outlet />
      <Toaster position="top-center" />
    </QueryClientProvider>
  );
}
