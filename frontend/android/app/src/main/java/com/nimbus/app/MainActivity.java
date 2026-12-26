package com.nimbus.app;

import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SkyAlertsPlugin.class); // before super, which starts the web view
        super.onCreate(savedInstanceState);
        // Chrome remote debugging (chrome://inspect) only for debuggable builds: with it on, anyone
        // with the phone and a cable can read the app's storage and call its JavaScript.
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debuggable);
    }

    // Capacitor leaves the page running behind other apps, so a playing timeline would go on
    // fetching and decoding. Stop its timers while the app cannot be seen. Not in onPause: the app
    // is still visible then (split screen, a permission dialog).
    @Override
    public void onStart() {
        super.onStart();
        if (getBridge() == null) return;
        getBridge().getWebView().onResume();
        getBridge().getWebView().resumeTimers();
    }

    @Override
    public void onStop() {
        super.onStop();
        if (getBridge() == null) return;
        getBridge().getWebView().onPause();
        getBridge().getWebView().pauseTimers();
    }
}
