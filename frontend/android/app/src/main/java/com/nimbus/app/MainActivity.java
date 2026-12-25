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
}
