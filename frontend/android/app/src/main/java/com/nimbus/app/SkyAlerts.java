package com.nimbus.app;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.TimeZone;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Notifications for rainbows, lightning, vivid skies, fog and stars without a push service. The server plans them
 * (GET /alerts/notifications); this class fetches the plan, sets an alarm for each one, and works
 * with the app closed and offline from then on. ios/App/App/SkyAlertsPlugin.swift does the same.
 */
public final class SkyAlerts {

    static final String CHANNEL = "sky_alerts";
    static final String ACTION_SHOW = "com.nimbus.app.SHOW_ALERT";
    static final String ACTION_REDRAW = "com.nimbus.app.REDRAW_WIDGET";
    static final String EXTRA_ALERT = "nimbus_alert";
    static final String WORK = "sky-alerts";
    private static final long RETRY_MS = TimeUnit.HOURS.toMillis(1);
    private static final long KEEP_SHOWN_MS = TimeUnit.DAYS.toMillis(3);

    private SkyAlerts() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("sky_alerts", Context.MODE_PRIVATE);
    }

    /**
     * The request to make, without the time zone; null turns the alerts off. {@code names}: a JSON array
     * with the name of each place in it, or "[]" to leave them out. Names stay on the phone.
     */
    static synchronized void configure(Context c, String url, String names) {
        if (url == null) {
            cancelAlarms(c);
            prefs(c).edit().clear().apply();
            WorkManager.getInstance(c).cancelUniqueWork(WORK);
            HorizonWidget.update(c);
            return;
        }
        if (!url.equals(prefs(c).getString("url", null)) || !names.equals(prefs(c).getString("names", "[]"))) {
            // Another place or other choices: the old plan is void even if the fetch fails.
            cancelAlarms(c);
            prefs(c).edit().putString("url", url).putString("names", names).remove("plan").remove("fetched").remove("covered")
                .remove("events").remove("sunsets").remove("forecast").apply();
            HorizonWidget.update(c);
        }
    }

    /** Fetch the plan and schedule it. Call off the main thread. */
    static void refresh(Context c) throws IOException, JSONException {
        String url = prefs(c).getString("url", null);
        if (url == null) return;
        try {
            JSONObject plan = new JSONObject(get(url + "&tz=" + Uri.encode(TimeZone.getDefault().getID())));
            synchronized (SkyAlerts.class) {
                // Turned off or changed while the request ran.
                if (url.equals(prefs(c).getString("url", null))) apply(c, plan);
            }
        } catch (IOException | JSONException e) {
            prefs(c).edit().putString("error", String.valueOf(e.getMessage())).apply();
            throw e;
        }
        forecast(c, url);
    }

    /** Tomorrow's weather at each place, for the widget. What cannot be fetched stays as it was. */
    private static void forecast(Context c, String url) {
        List<double[]> places = HorizonForecast.places(url);
        JSONArray days = new JSONArray();
        try {
            JSONArray old = new JSONArray(prefs(c).getString("forecast", "[]"));
            for (int i = 0; i < places.size(); i++) {
                double[] p = places.get(i);
                Object got = old.opt(i);
                try {
                    if (p != null) got = HorizonForecast.days(new JSONObject(get(url.substring(0, url.indexOf("/alerts/"))
                        + "/forecasts/point?lat=" + p[0] + "&lon=" + p[1])), p[0], p[1]);
                } catch (IOException | JSONException e) {
                    // The alerts are in; this place's card waits for the next fetch.
                }
                days.put(got == null ? new JSONArray() : got);
            }
        } catch (JSONException e) {
            return;
        }
        synchronized (SkyAlerts.class) {
            if (places.isEmpty() || !url.equals(prefs(c).getString("url", null))) return;
            prefs(c).edit().putString("forecast", days.toString()).apply();
        }
        HorizonWidget.update(c);
    }

    static synchronized void apply(Context c, JSONObject plan) throws JSONException {
        long now = System.currentTimeMillis();
        JSONArray next = plan.getJSONArray("notifications");
        JSONArray names = new JSONArray(prefs(c).getString("names", "[]"));
        for (int i = 0; i < next.length(); i++) {
            JSONObject n = next.getJSONObject(i);
            String name = names.optString(n.optInt("place", -1), "");
            // With a single place there is no question which one is meant.
            if (names.length() > 1 && !name.isEmpty()) n.put("title", n.getString("title") + " \u00b7 " + name);
        }
        SharedPreferences.Editor edit = prefs(c).edit();
        // While today's run is not in yet, what is scheduled stays.
        if (plan.getBoolean("ready") || !prefs(c).contains("plan")) {
            cancelAlarms(c);
            edit.putString("plan", next.toString());
            JSONArray events = plan.optJSONArray("events"); // for the widget; an older server sends none
            if (events == null) events = new JSONArray();
            for (int i = 0; i < events.length(); i++) {
                JSONObject e = events.getJSONObject(i);
                e.put("name", names.optString(e.optInt("place", -1), ""));
            }
            edit.putString("events", events.toString()).putString("sunsets", String.valueOf(plan.optJSONArray("sunsets_ms")));
        }
        edit.putLong("fetched", now).putLong("next", plan.getLong("next_fetch_ms"));
        edit.putBoolean("covered", plan.getBoolean("covered")).remove("error").apply();
        setAlarms(c);
        HorizonWidget.update(c);
    }

    /** Set the alarm of every planned notification that is still to come (alarms do not survive a reboot). */
    static synchronized void setAlarms(Context c) {
        AlarmManager alarms = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        for (JSONObject n : planned(c)) {
            if (n.optLong("until_ms") <= System.currentTimeMillis() || shown(c).has(n.optString("id"))) continue;
            // Within minutes is close enough half an hour ahead, and needs no exact-alarm permission.
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, n.optLong("at_ms"), alarmIntent(c, n));
        }
    }

    private static void cancelAlarms(Context c) {
        AlarmManager alarms = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        for (JSONObject n : planned(c)) alarms.cancel(alarmIntent(c, n));
    }

    private static PendingIntent alarmIntent(Context c, JSONObject n) {
        // The data URI tells the alarms apart; extras alone would not.
        Intent i = new Intent(c, SkyAlertReceiver.class)
            .setAction(ACTION_SHOW)
            .setData(Uri.fromParts("nimbus-alert", n.optString("id"), null))
            .putExtra(EXTRA_ALERT, n.toString());
        return PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static synchronized void show(Context c, JSONObject n) throws JSONException {
        String id = n.getString("id");
        JSONObject shown = shown(c);
        long now = System.currentTimeMillis();
        if (shown.has(id) || n.getLong("until_ms") <= now) return;
        NotificationManagerCompat manager = NotificationManagerCompat.from(c);
        if (!manager.areNotificationsEnabled()) return;
        createChannel(c);

        Intent open = new Intent(c, MainActivity.class)
            .setData(Uri.fromParts("nimbus-alert", id, null))
            .putExtra(EXTRA_ALERT, n.toString())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        String body = n.getString("body");
        try {
            manager.notify(id, 1, new NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_sky_alert)
                .setContentTitle(n.getString("title"))
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setContentIntent(PendingIntent.getActivity(c, 0, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                .setTimeoutAfter(n.getLong("until_ms") - now)
                .setAutoCancel(true)
                .build());
        } catch (SecurityException e) {
            return; // the permission was withdrawn just now
        }
        shown.put(id, now);
        List<String> old = new ArrayList<>();
        for (Iterator<String> k = shown.keys(); k.hasNext(); ) {
            String key = k.next();
            if (shown.getLong(key) < now - KEEP_SHOWN_MS) old.add(key);
        }
        for (String key : old) shown.remove(key);
        prefs(c).edit().putString("shown", shown.toString()).apply();
    }

    /** Queue the next fetch. WorkManager waits for a network and survives a reboot. */
    static void scheduleFetch(Context c, boolean fromWorker) {
        if (!prefs(c).contains("url")) return;
        long now = System.currentTimeMillis();
        long next = prefs(c).getLong("next", 0);
        OneTimeWorkRequest work = new OneTimeWorkRequest.Builder(SkyAlertsWorker.class)
            .setInitialDelay(next > now ? next - now : RETRY_MS, TimeUnit.MILLISECONDS)
            .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.MINUTES)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build();
        // From the worker itself: after it, as replacing would cancel it.
        WorkManager.getInstance(c).enqueueUniqueWork(WORK,
            fromWorker ? ExistingWorkPolicy.APPEND_OR_REPLACE : ExistingWorkPolicy.REPLACE, work);
    }

    static JSONObject status(Context c) throws JSONException {
        SharedPreferences p = prefs(c);
        JSONArray coming = new JSONArray();
        for (JSONObject n : planned(c)) {
            if (n.optLong("until_ms") > System.currentTimeMillis()) coming.put(n);
        }
        return new JSONObject()
            .put("url", p.contains("url") ? p.getString("url", null) : JSONObject.NULL)
            .put("fetchedMs", p.getLong("fetched", 0))
            .put("nextFetchMs", p.getLong("next", 0))
            .put("covered", p.getBoolean("covered", false))
            .put("names", new JSONArray(p.getString("names", "[]")))
            .put("forecast", p.contains("forecast"))
            .put("error", p.contains("error") ? p.getString("error", null) : JSONObject.NULL)
            .put("notifications", coming);
    }

    static void createChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Sky alerts", NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription("Rainbows, lightning, vivid skies, fog and stars at your places");
        c.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    private static List<JSONObject> planned(Context c) {
        List<JSONObject> out = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(prefs(c).getString("plan", "[]"));
            for (int i = 0; i < a.length(); i++) out.add(a.getJSONObject(i));
        } catch (JSONException e) {
            // Nothing usable stored: the next fetch replaces it.
        }
        return out;
    }

    private static JSONObject shown(Context c) {
        try {
            return new JSONObject(prefs(c).getString("shown", "{}"));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    private static String get(String url) throws IOException {
        HttpURLConnection http = (HttpURLConnection) new URL(url).openConnection();
        http.setConnectTimeout(20_000);
        http.setReadTimeout(30_000);
        try {
            int code = http.getResponseCode();
            if (code != 200) throw new IOException("The server answered " + code);
            try (InputStream in = http.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
        } finally {
            http.disconnect();
        }
    }
}
