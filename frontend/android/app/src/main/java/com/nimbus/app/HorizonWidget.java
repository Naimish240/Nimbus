package com.nimbus.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.format.DateFormat;
import android.view.View;
import android.widget.RemoteViews;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The horizon widget: tomorrow's weather at each saved place, then a card for each sky event coming up
 * there, from what SkyAlerts last fetched. The cards are a stack: swiped up and down, turned with the
 * arrows, and by the home screen itself now and then if it does that. A tap opens the place or the event in the app.
 */
public class HorizonWidget extends AppWidgetProvider {

    static final String ACTION_TURN = "com.nimbus.app.TURN_CARD";
    static final String EXTRA_NEXT = "next";
    static final int MAX_CARDS = 8;
    private static final int MAX_HEIGHT_PX = 440;

    @Override
    public void onUpdate(Context c, AppWidgetManager manager, int[] ids) {
        for (int id : ids) manager.updateAppWidget(id, views(c, id, manager.getAppWidgetOptions(id)));
        updateWhenNextEnds(c);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context c, AppWidgetManager manager, int id, Bundle options) {
        manager.updateAppWidget(id, views(c, id, options));
    }

    @Override
    public void onReceive(Context c, Intent intent) {
        if (!ACTION_TURN.equals(intent.getAction())) {
            super.onReceive(c, intent);
            return;
        }
        int id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        RemoteViews turn = new RemoteViews(c.getPackageName(), R.layout.horizon_widget);
        if (intent.getBooleanExtra(EXTRA_NEXT, true)) turn.showNext(R.id.horizon_cards);
        else turn.showPrevious(R.id.horizon_cards);
        AppWidgetManager.getInstance(c).partiallyUpdateAppWidget(id, turn);
    }

    /** Draw all of them again: the forecast, the settings or the time changed. */
    static void update(Context c) {
        AppWidgetManager manager = AppWidgetManager.getInstance(c);
        if (manager == null) return; // a device without widgets
        int[] ids = manager.getAppWidgetIds(new ComponentName(c, HorizonWidget.class));
        if (ids == null || ids.length == 0) return;
        for (int id : ids) manager.updateAppWidget(id, views(c, id, manager.getAppWidgetOptions(id)));
        updateWhenNextEnds(c);
    }

    /** What is over leaves the widget. Does not wake the phone: nobody is looking then. */
    private static void updateWhenNextEnds(Context c) {
        long next = HorizonForecast.cards(c).isEmpty() ? Long.MAX_VALUE : HorizonForecast.midnight();
        for (JSONObject e : coming(c)) next = Math.min(next, e.optLong("end_ms"));
        AlarmManager alarms = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        PendingIntent again = PendingIntent.getBroadcast(c, 0, new Intent(c, SkyAlertReceiver.class)
            .setAction(SkyAlerts.ACTION_REDRAW), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (next < Long.MAX_VALUE) alarms.set(AlarmManager.RTC, next + 1000, again);
        else alarms.cancel(again);
    }

    static List<JSONObject> coming(Context c) {
        List<JSONObject> out = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(SkyAlerts.prefs(c).getString("events", "[]"));
            for (int i = 0; i < a.length() && out.size() < MAX_CARDS; i++) {
                if (a.getJSONObject(i).optLong("end_ms") > System.currentTimeMillis()) out.add(a.getJSONObject(i));
            }
        } catch (JSONException e) {
            // Nothing usable stored: the next fetch replaces it.
        }
        return out;
    }

    /** All cards: the everyday one of each place, then what is special. */
    static List<JSONObject> cards(Context c) {
        List<JSONObject> out = HorizonForecast.cards(c);
        out.addAll(coming(c));
        return out;
    }

    static RemoteViews views(Context c, int id, Bundle options) {
        List<JSONObject> events = cards(c);
        int[] size = size(c, options, events.size());
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.horizon_widget);
        boolean several = events.size() > 1;
        v.setViewVisibility(R.id.horizon_cards, several ? View.VISIBLE : View.GONE);
        v.setViewVisibility(R.id.horizon_previous, several ? View.VISIBLE : View.GONE);
        v.setViewVisibility(R.id.horizon_next, several ? View.VISIBLE : View.GONE);
        v.setViewVisibility(R.id.horizon_single, several ? View.GONE : View.VISIBLE);
        if (!several) {
            JSONObject only = events.isEmpty() ? null : events.get(0);
            String[] words = quietWords(c);
            v.setImageViewBitmap(R.id.horizon_single, only == null
                ? HorizonScene.quiet(words[0], words[1], words[2], size[0], size[1])
                : HorizonScene.event(c, only, 0, 1, size[0], size[1]));
            v.setContentDescription(R.id.horizon_single, only == null
                ? words[0] + ". " + words[1] + ". " + words[2] : HorizonScene.describe(c, only));
            Intent open = open(c).setData(Uri.fromParts("nimbus-widget", id + "/single", null));
            if (only != null) open.putExtra(SkyAlerts.EXTRA_ALERT, only.toString());
            v.setOnClickPendingIntent(R.id.horizon_single, PendingIntent.getActivity(c, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
            return v;
        }
        centre(c, v, options);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            RemoteViews.RemoteCollectionItems.Builder cards = new RemoteViews.RemoteCollectionItems.Builder()
                .setHasStableIds(true).setViewTypeCount(1);
            for (int i = 0; i < events.size(); i++) cards.addItem(i, card(c, events, i, size));
            v.setRemoteAdapter(R.id.horizon_cards, cards.build());
        } else {
            v.setRemoteAdapter(R.id.horizon_cards, new Intent(c, HorizonCards.class)
                .putExtra(HorizonCards.EXTRA_SIZE, size)
                // The system keeps an adapter for as long as this does not change.
                .setData(Uri.fromParts("nimbus-widget", id + "/" + size[0] + "x" + size[1] + "/" + events.hashCode(), null)));
        }
        // Each card adds its event; that needs a mutable intent. It names its target, so nobody can redirect it.
        int mutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0;
        v.setPendingIntentTemplate(R.id.horizon_cards, PendingIntent.getActivity(c, 0,
            open(c).setData(Uri.fromParts("nimbus-widget", id + "/cards", null)), PendingIntent.FLAG_UPDATE_CURRENT | mutable));
        v.setOnClickPendingIntent(R.id.horizon_previous, turn(c, id, false));
        v.setOnClickPendingIntent(R.id.horizon_next, turn(c, id, true));
        return v;
    }

    /**
     * A StackView gives its cards 90% of its size and puts the front one at the bottom left, so that the
     * others show behind it. This makes the front one as large as the widget, and so centred: the others
     * lie hidden below it until it is swiped away.
     */
    private static void centre(Context c, RemoteViews v, Bundle options) {
        float density = c.getResources().getDisplayMetrics().density;
        float[] dp = dp(options);
        int frame = (int) Math.ceil(4 * density); // empty edge around each card
        v.setViewPadding(R.id.horizon_cards, -frame, -Math.round(dp[1] * density / 10) - frame,
            -Math.round(dp[0] * density / 10) - frame, -frame);
    }

    static RemoteViews card(Context c, List<JSONObject> events, int i, int[] size) {
        JSONObject e = events.get(i);
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.horizon_card);
        Bitmap scene = HorizonScene.event(c, e, i, events.size(), size[0], size[1]);
        v.setImageViewBitmap(R.id.horizon_scene, scene);
        v.setContentDescription(R.id.horizon_scene, HorizonScene.describe(c, e) + ". " + (i + 1) + " of " + events.size());
        v.setOnClickFillInIntent(R.id.horizon_scene, new Intent().putExtra(SkyAlerts.EXTRA_ALERT, e.toString()));
        return v;
    }

    private static Intent open(Context c) {
        return new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }

    private static PendingIntent turn(Context c, int id, boolean next) {
        Intent i = new Intent(c, HorizonWidget.class).setAction(ACTION_TURN)
            .setData(Uri.fromParts("nimbus-widget", id + (next ? "/next" : "/previous"), null))
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id).putExtra(EXTRA_NEXT, next);
        return PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static String[] quietWords(Context c) {
        if (!SkyAlerts.prefs(c).contains("url")) return new String[] { "Nimbus", "Turn on Sky Alerts", "Tap to open" };
        if (!SkyAlerts.prefs(c).contains("fetched")) return new String[] { "Nimbus", "Waiting for the forecast", "" };
        String foot = "";
        try {
            JSONArray sunsets = new JSONArray(SkyAlerts.prefs(c).getString("sunsets", "[]"));
            for (int i = sunsets.length() - 1; i >= 0; i--) {
                if (sunsets.getLong(i) > System.currentTimeMillis()) {
                    foot = "Sunset " + DateFormat.getTimeFormat(c).format(new Date(sunsets.getLong(i)));
                }
            }
        } catch (JSONException e) {
            // Without the sunset, then.
        }
        return SkyAlerts.prefs(c).getBoolean("covered", false)
            ? new String[] { "Quiet sky", "Nothing special coming up", foot }
            : new String[] { "No forecast", "No WRF run covers this place", foot };
    }

    /** Width and height in portrait. */
    private static float[] dp(Bundle options) {
        float wide = options == null ? 0 : options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH);
        float high = options == null ? 0 : options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        return wide <= 0 || high <= 0 ? new float[] { 156, 156 } : new float[] { wide, high };
    }

    /** Pixels to draw: the widget's shape in portrait, capped so that all cards fit in one update. */
    private static int[] size(Context c, Bundle options, int cards) {
        float wide = dp(options)[0], high = dp(options)[1];
        float shape = Math.max(0.4f, Math.min(2.6f, wide / high));
        float px = Math.min(MAX_HEIGHT_PX * Math.max(1, 0.9f / shape), Math.min(high, wide / shape) * c.getResources().getDisplayMetrics().density);
        // The system refuses an update with more than one and a half screens of pictures.
        android.util.DisplayMetrics screen = c.getResources().getDisplayMetrics();
        double each = 1.2 * screen.widthPixels * screen.heightPixels / Math.max(1, cards);
        px = (float) Math.min(px, Math.sqrt(each / shape));
        return new int[] { (int) (px * shape), (int) px };
    }
}
