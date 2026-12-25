package com.nimbus.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import org.json.JSONException;
import org.json.JSONObject;

/** Shows a notification when its alarm goes off, and sets the alarms again after a reboot or update. */
public class SkyAlertReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (SkyAlerts.ACTION_REDRAW.equals(intent.getAction())) {
            HorizonWidget.update(context);
            return;
        }
        if (!SkyAlerts.ACTION_SHOW.equals(intent.getAction())) {
            SkyAlerts.setAlarms(context);
            return;
        }
        try {
            SkyAlerts.show(context, new JSONObject(String.valueOf(intent.getStringExtra(SkyAlerts.EXTRA_ALERT))));
        } catch (JSONException e) {
            Log.e("SkyAlerts", "Unreadable alert", e);
        }
    }
}
