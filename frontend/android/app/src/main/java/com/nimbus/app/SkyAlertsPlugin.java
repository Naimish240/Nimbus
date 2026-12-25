package com.nimbus.app;

import android.Manifest;
import android.content.Intent;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;

/** SkyAlerts for the web code (src/lib/sky-alerts.ts). */
@CapacitorPlugin(
    name = "SkyAlerts",
    permissions = @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
)
public class SkyAlertsPlugin extends Plugin {

    private final ExecutorService io = Executors.newSingleThreadExecutor();

    /** {url: string | null, names?: string[]}: set the request (null: off) and fetch at once. */
    @PluginMethod
    public void configure(PluginCall call) {
        SkyAlerts.configure(getContext(), call.getString("url"), call.getArray("names", new JSArray()).toString());
        refresh(call);
    }

    @PluginMethod
    public void refresh(PluginCall call) {
        io.execute(() -> {
            try {
                SkyAlerts.refresh(getContext());
            } catch (Exception e) {
                // Kept as `error` in the status; the background fetch tries again.
            }
            SkyAlerts.scheduleFetch(getContext(), false);
            status(call);
        });
    }

    @PluginMethod
    public void status(PluginCall call) {
        try {
            call.resolve(JSObject.fromJSONObject(SkyAlerts.status(getContext())));
        } catch (JSONException e) {
            call.reject(e.getMessage());
        }
    }

    /** Also called with the launch intent, so a tap opens the event whether or not the app was running. */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String alert = intent == null ? null : intent.getStringExtra(SkyAlerts.EXTRA_ALERT);
        if (alert == null) return;
        intent.removeExtra(SkyAlerts.EXTRA_ALERT);
        try {
            notifyListeners("alertOpened", new JSObject(alert), true);
        } catch (JSONException e) {
            // Not one of ours.
        }
    }

    @Override
    protected void handleOnDestroy() {
        io.shutdown();
        super.handleOnDestroy();
    }
}
