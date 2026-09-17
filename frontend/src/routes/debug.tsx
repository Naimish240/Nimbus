import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import {
  ChevronLeft,
  Activity,
  Server,
  Globe,
  Wifi,
  CheckCircle2,
  AlertCircle,
  Clock,
  Play,
  RotateCcw,
  Save,
  Copy,
  Trash2,
  Terminal,
  ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { getApiBaseUrl, setApiBaseUrl, resetApiBaseUrl, DEFAULT_API_BASE_URL } from "@/lib/config";

export const Route = createFileRoute("/debug")({
  component: DebugPage,
});

interface RequestLog {
  id: string;
  time: string;
  name: string;
  url: string;
  method: string;
  status?: number;
  statusText?: string;
  durationMs?: number;
  response?: string;
  error?: string;
  loading: boolean;
}

function DebugPage() {
  const [currentUrl, setCurrentUrl] = useState<string>(getApiBaseUrl());
  const [savedUrl, setSavedUrl] = useState<string>(getApiBaseUrl());
  const [logs, setLogs] = useState<RequestLog[]>([]);
  const [isRunningAll, setIsRunningAll] = useState<boolean>(false);
  const [customPath, setCustomPath] = useState<string>("/");
  const [saveNotification, setSaveNotification] = useState<string | null>(null);

  // Client info
  const [clientInfo, setClientInfo] = useState<{
    origin: string;
    href: string;
    online: boolean;
    userAgent: string;
  }>({
    origin: "",
    href: "",
    online: true,
    userAgent: "",
  });

  useEffect(() => {
    if (typeof window !== "undefined") {
      setClientInfo({
        origin: window.location.origin,
        href: window.location.href,
        online: navigator.onLine,
        userAgent: navigator.userAgent,
      });
    }
  }, []);

  const handleSaveUrl = (urlToSave: string) => {
    setApiBaseUrl(urlToSave);
    const updated = getApiBaseUrl();
    setCurrentUrl(updated);
    setSavedUrl(updated);
    setSaveNotification("API Base URL saved!");
    setTimeout(() => setSaveNotification(null), 3000);
  };

  const handleResetUrl = () => {
    resetApiBaseUrl();
    const updated = getApiBaseUrl();
    setCurrentUrl(updated);
    setSavedUrl(updated);
    setSaveNotification("Reset to default URL: " + DEFAULT_API_BASE_URL);
    setTimeout(() => setSaveNotification(null), 3000);
  };

  const executeRequest = async (name: string, endpointOrUrl: string, method: string = "GET") => {
    const fullUrl = endpointOrUrl.startsWith("http://") || endpointOrUrl.startsWith("https://")
      ? endpointOrUrl
      : `${currentUrl.replace(/\/+$/, "")}${endpointOrUrl.startsWith("/") ? "" : "/"}${endpointOrUrl}`;

    const logId = `${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
    const startTime = performance.now();

    const newLog: RequestLog = {
      id: logId,
      time: new Date().toLocaleTimeString(),
      name,
      url: fullUrl,
      method,
      loading: true,
    };

    setLogs((prev) => [newLog, ...prev]);

    try {
      const response = await fetch(fullUrl, {
        method,
        headers: {
          Accept: "application/json, text/plain, */*",
        },
      });

      const durationMs = Math.round(performance.now() - startTime);
      let responseBodyText = "";
      const contentType = response.headers.get("content-type") || "";

      if (contentType.includes("application/json")) {
        try {
          const json = await response.json();
          responseBodyText = JSON.stringify(json, null, 2);
        } catch {
          responseBodyText = await response.text();
        }
      } else {
        responseBodyText = await response.text();
      }

      setLogs((prev) =>
        prev.map((log) =>
          log.id === logId
            ? {
                ...log,
                loading: false,
                status: response.status,
                statusText: response.statusText || (response.ok ? "OK" : "Error"),
                durationMs,
                response: responseBodyText.slice(0, 4000), // Preview limit
              }
            : log
        )
      );
    } catch (err: any) {
      const durationMs = Math.round(performance.now() - startTime);
      setLogs((prev) =>
        prev.map((log) =>
          log.id === logId
            ? {
                ...log,
                loading: false,
                status: 0,
                statusText: "Network / CORS Error",
                durationMs,
                error: err?.message || String(err),
                response: `Error details:\n${err?.stack || err?.message || String(err)}\n\nPossible reasons:\n1. Server is not reachable at ${fullUrl}\n2. Cleartext HTTP blocked\n3. CORS blocked\n4. Wrong Wi-Fi IP or Firewall blocking port`,
              }
            : log
        )
      );
    }
  };

  const runAllTests = async () => {
    setIsRunningAll(true);
    // 1. Root / health
    await executeRequest("Health Check (/)", "/");
    // 2. Global forecast test
    const nowIso = new Date().toISOString();
    await executeRequest("Global Forecast (GFS)", `/forecasts/gfs/global?target_time=${encodeURIComponent(nowIso)}`);
    // 3. Profile test
    await executeRequest("Point Profile (GFS)", `/forecasts/gfs/profile?lat=46.21&lon=7.45&target_time=${encodeURIComponent(nowIso)}`);
    setIsRunningAll(false);
  };

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* Top Header */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-border/50 bg-background/90 px-4 py-3 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <Link
            to="/"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-border/50 bg-card hover:bg-muted text-foreground transition-colors"
          >
            <ChevronLeft className="h-5 w-5" />
          </Link>
          <div>
            <h1 className="text-base font-bold flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" /> API & Network Diagnostics
            </h1>
            <p className="text-[11px] text-muted-foreground font-mono">Test and monitor backend connectivity</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to="/"
            className="text-xs px-3 py-1.5 rounded-md bg-primary text-primary-foreground font-medium hover:bg-primary/90"
          >
            Back to Map
          </Link>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 p-4 md:p-6 max-w-4xl w-full mx-auto space-y-6 pb-20">
        {/* Save notification toast */}
        {saveNotification && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs flex items-center gap-2 animate-in fade-in">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{saveNotification}</span>
          </div>
        )}

        {/* 1. Target API Server Configuration Card */}
        <div className="rounded-xl border border-border/60 bg-card/60 p-4 shadow-sm backdrop-blur-sm space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold">Active Backend Server URL</h2>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-muted text-muted-foreground">
              {currentUrl === savedUrl ? "Applied" : "Unsaved changes"}
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={currentUrl}
              onChange={(e) => setCurrentUrl(e.target.value)}
              placeholder="https://nimbus-server.wayhike.com"
              className="flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <div className="flex gap-2">
              <Button
                type="button"
                onClick={() => handleSaveUrl(currentUrl)}
                className="flex items-center gap-1.5 text-xs h-9 px-3"
              >
                <Save className="h-3.5 w-3.5" /> Save & Apply
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleResetUrl}
                className="flex items-center gap-1.5 text-xs h-9 px-3"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset
              </Button>
            </div>
          </div>

          {/* Quick presets */}
          <div className="space-y-1.5">
            <span className="text-[11px] text-muted-foreground">Quick presets:</span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setCurrentUrl("https://nimbus-server.wayhike.com");
                  handleSaveUrl("https://nimbus-server.wayhike.com");
                }}
                className="text-[11px] font-mono px-2.5 py-1 rounded border border-primary/50 bg-primary/10 text-primary hover:bg-primary/20"
              >
                nimbus-server.wayhike.com (Production)
              </button>
              <button
                type="button"
                onClick={() => {
                  setCurrentUrl("http://192.168.1.4:8000");
                  handleSaveUrl("http://192.168.1.4:8000");
                }}
                className="text-[11px] font-mono px-2.5 py-1 rounded border border-border/50 bg-background hover:bg-muted"
              >
                192.168.1.4:8000 (LAN)
              </button>
              <button
                type="button"
                onClick={() => {
                  setCurrentUrl("http://10.0.2.2:8000");
                  handleSaveUrl("http://10.0.2.2:8000");
                }}
                className="text-[11px] font-mono px-2.5 py-1 rounded border border-border/50 bg-background hover:bg-muted"
              >
                10.0.2.2:8000 (Android Emulator)
              </button>
              <button
                type="button"
                onClick={() => {
                  setCurrentUrl("http://localhost:8000");
                  handleSaveUrl("http://localhost:8000");
                }}
                className="text-[11px] font-mono px-2.5 py-1 rounded border border-border/50 bg-background hover:bg-muted"
              >
                localhost:8000 (Desktop)
              </button>
            </div>
          </div>
        </div>

        {/* 2. Quick Test Buttons */}
        <div className="rounded-xl border border-border/60 bg-card/60 p-4 shadow-sm backdrop-blur-sm space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Play className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-semibold">Live Connectivity Tests</h2>
            </div>
            <Button
              size="sm"
              disabled={isRunningAll}
              onClick={runAllTests}
              className="h-8 text-xs font-medium gap-1.5"
            >
              <Activity className="h-3.5 w-3.5" />
              {isRunningAll ? "Running..." : "Run All Tests"}
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Button
              variant="outline"
              onClick={() => executeRequest("Health Check", "/")}
              className="text-xs justify-start h-auto py-2.5 px-3 flex flex-col items-start gap-1"
            >
              <span className="font-semibold text-foreground">Ping Root (GET /)</span>
              <span className="text-[10px] text-muted-foreground font-mono">Tests server reachability</span>
            </Button>

            <Button
              variant="outline"
              onClick={() => {
                const nowIso = new Date().toISOString();
                executeRequest("Global Forecast", `/forecasts/gfs/global?target_time=${encodeURIComponent(nowIso)}`);
              }}
              className="text-xs justify-start h-auto py-2.5 px-3 flex flex-col items-start gap-1"
            >
              <span className="font-semibold text-foreground">Global Forecast</span>
              <span className="text-[10px] text-muted-foreground font-mono">/forecasts/gfs/global</span>
            </Button>

            <Button
              variant="outline"
              onClick={() => {
                const nowIso = new Date().toISOString();
                executeRequest("Point Profile", `/forecasts/gfs/profile?lat=46.21&lon=7.45&target_time=${encodeURIComponent(nowIso)}`);
              }}
              className="text-xs justify-start h-auto py-2.5 px-3 flex flex-col items-start gap-1"
            >
              <span className="font-semibold text-foreground">Point Profile</span>
              <span className="text-[10px] text-muted-foreground font-mono">/forecasts/gfs/profile</span>
            </Button>
          </div>

          {/* Custom path tester */}
          <div className="pt-2 border-t border-border/40 flex gap-2">
            <input
              type="text"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              placeholder="/custom/endpoint or full URL"
              className="flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <Button
              size="sm"
              onClick={() => executeRequest("Custom Query", customPath)}
              className="text-xs h-auto py-1.5 px-3 shrink-0"
            >
              Send Request
            </Button>
          </div>
        </div>

        {/* 3. Client Environment Info */}
        <div className="rounded-xl border border-border/60 bg-card/60 p-4 shadow-sm backdrop-blur-sm space-y-2">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold">Environment & WebView Info</h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] font-mono">
            <div className="p-2 rounded bg-muted/50 border border-border/40">
              <span className="text-muted-foreground block">App Origin:</span>
              <span className="text-foreground select-all break-all">{clientInfo.origin || "(local)"}</span>
            </div>
            <div className="p-2 rounded bg-muted/50 border border-border/40">
              <span className="text-muted-foreground block">Network Online:</span>
              <span className={clientInfo.online ? "text-emerald-400 font-bold" : "text-rose-400 font-bold"}>
                {clientInfo.online ? "ONLINE" : "OFFLINE"}
              </span>
            </div>
            <div className="p-2 rounded bg-muted/50 border border-border/40 md:col-span-2">
              <span className="text-muted-foreground block">User Agent:</span>
              <span className="text-foreground text-[10px] break-all">{clientInfo.userAgent}</span>
            </div>
          </div>
        </div>

        {/* 4. Live Request Log / Output Inspector */}
        <div className="rounded-xl border border-border/60 bg-card/60 p-4 shadow-sm backdrop-blur-sm space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-amber-400" />
              <h2 className="text-sm font-semibold">Live Request Log ({logs.length})</h2>
            </div>
            {logs.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLogs([])}
                className="h-7 text-xs text-muted-foreground hover:text-foreground gap-1"
              >
                <Trash2 className="h-3 w-3" /> Clear
              </Button>
            )}
          </div>

          {logs.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted-foreground rounded-lg border border-dashed border-border/60">
              No requests made yet. Tap any test button above to run live diagnostics.
            </div>
          ) : (
            <div className="space-y-3">
              {logs.map((log) => {
                const isSuccess = log.status && log.status >= 200 && log.status < 300;
                const isError = !log.loading && (!log.status || log.status >= 400);

                return (
                  <div
                    key={log.id}
                    className={`rounded-lg border p-3.5 text-xs transition-all ${
                      log.loading
                        ? "border-sky-500/40 bg-sky-500/5"
                        : isSuccess
                        ? "border-emerald-500/40 bg-emerald-500/5"
                        : isError
                        ? "border-rose-500/40 bg-rose-500/5"
                        : "border-border/60 bg-background"
                    }`}
                  >
                    {/* Log Entry Header */}
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-2">
                        {log.loading ? (
                          <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                        ) : isSuccess ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        ) : (
                          <AlertCircle className="h-4 w-4 text-rose-400" />
                        )}
                        <span className="font-semibold text-foreground">{log.name}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                          {log.method}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 font-mono text-[11px]">
                        {log.status !== undefined && (
                          <span
                            className={`font-bold px-2 py-0.5 rounded text-[10px] ${
                              isSuccess
                                ? "bg-emerald-500/20 text-emerald-300"
                                : "bg-rose-500/20 text-rose-300"
                            }`}
                          >
                            {log.status > 0 ? `${log.status} ${log.statusText}` : log.statusText}
                          </span>
                        )}
                        {log.durationMs !== undefined && (
                          <span className="text-muted-foreground">{log.durationMs}ms</span>
                        )}
                        <span className="text-muted-foreground">{log.time}</span>
                      </div>
                    </div>

                    {/* URL */}
                    <div className="font-mono text-[11px] text-muted-foreground break-all bg-background/80 p-1.5 rounded border border-border/40 mb-2">
                      {log.url}
                    </div>

                    {/* Error message */}
                    {log.error && (
                      <div className="mb-2 p-2 rounded bg-rose-500/10 border border-rose-500/30 text-rose-300 font-mono text-[11px] whitespace-pre-wrap">
                        {log.error}
                      </div>
                    )}

                    {/* Response body */}
                    {log.response && (
                      <div className="mt-2 space-y-1">
                        <div className="text-[10px] font-mono text-muted-foreground">Response Preview:</div>
                        <pre className="max-h-56 overflow-auto rounded bg-zinc-950 p-2 text-[10px] font-mono text-zinc-200 border border-zinc-800 select-all whitespace-pre-wrap">
                          {log.response}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

