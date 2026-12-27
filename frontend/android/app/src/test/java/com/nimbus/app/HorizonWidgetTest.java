package com.nimbus.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.AlarmManager;
import android.app.Application;
import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.view.View;
import android.widget.StackView;
import android.widget.RemoteViews;
import androidx.test.core.app.ApplicationProvider;
import androidx.work.Configuration;
import androidx.work.testing.WorkManagerTestInitHelper;
import java.io.File;
import java.io.FileOutputStream;
import java.util.Calendar;
import java.util.List;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;

/** The horizon widget on a simulated Android. The pictures go to app/build/horizon for a look. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, application = Application.class, qualifiers = "xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class HorizonWidgetTest {

    private static final long MIN = 60_000;
    private final Context c = ApplicationProvider.getApplicationContext();

    @Before
    public void start() {
        WorkManagerTestInitHelper.initializeTestWorkManager(c, new Configuration.Builder().build());
        SkyAlerts.configure(c, "http://127.0.0.1:1/x", "[\"Home\",\"Hill house\"]");
    }

    private static long today(int hour, int minute) {
        Calendar t = Calendar.getInstance();
        t.set(Calendar.HOUR_OF_DAY, hour);
        t.set(Calendar.MINUTE, minute);
        t.set(Calendar.SECOND, 0);
        return t.getTimeInMillis();
    }

    private static JSONObject event(String type, String label, long start, long peak, long end) throws Exception {
        return new JSONObject().put("id", type).put("type", type).put("label", label).put("score", 80)
            .put("start_ms", start).put("time_ms", peak).put("end_ms", end).put("lat", 28.61).put("lon", 77.21)
            .put("look_deg", JSONObject.NULL);
    }

    private static JSONObject soon(String type, int inMinutes, int place) throws Exception {
        long t = System.currentTimeMillis() + inMinutes * MIN;
        return event(type, "A " + type, t, t + 10 * MIN, t + 30 * MIN).put("place", place);
    }

    private void plan(JSONObject... events) throws Exception {
        SkyAlerts.apply(c, new JSONObject().put("ready", true).put("covered", true).put("notifications", new JSONArray())
            .put("events", new JSONArray(List.of(events))).put("next_fetch_ms", System.currentTimeMillis() + 60 * MIN)
            .put("sunsets_ms", new JSONArray(List.of(today(17, 28) + 24 * 60 * MIN))));
    }

    private static void save(String name, Bitmap b) throws Exception {
        File dir = new File("build/horizon");
        dir.mkdirs();
        try (FileOutputStream out = new FileOutputStream(new File(dir, name + ".png"))) {
            b.compress(Bitmap.CompressFormat.PNG, 100, out);
        }
    }

    @Test
    public void drawsEveryScene() throws Exception {
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Kolkata"));
        JSONObject[] all = {
            event("rainbow", "Rainbow chance", today(16, 15), today(16, 40), today(17, 0)).put("look_deg", 62),
            event("lightning", "Storms likely", today(23, 58), today(23, 59), today(23, 59) + 121 * MIN).put("look_deg", 315).put("name", "Home"),
            event("stars", "Clear stars", today(23, 58), today(23, 59), today(23, 59) + 200 * MIN).put("moon_pct", 12).put("moon_waxing", true),
            event("stars", "Clear stars", today(23, 58), today(23, 59), today(23, 59) + 200 * MIN).put("moon_pct", 70).put("moon_waxing", false),
            event("sunset", "Pink sunset", today(17, 0), today(17, 27), today(17, 47)).put("tone", "pink").put("look_deg", 243),
            event("sunset", "Golden sunset", today(17, 0), today(17, 27), today(17, 47)).put("tone", "golden").put("look_deg", 243),
            event("sunrise", "Pink and golden sunrise", today(7, 0) + 1440 * MIN, today(7, 8) + 1440 * MIN, today(7, 28) + 1440 * MIN)
                .put("tone", "pink and golden").put("look_deg", 117).put("name", "Hill house"),
            event("valley_fog", "Valley fog likely", today(7, 0), today(8, 15), today(9, 0)).put("name", "Hill house"),
            event("cloud_sea", "Sea of clouds likely", today(6, 0), today(7, 15), today(9, 0)),
        };
        for (int i = 0; i < all.length; i++) {
            Bitmap b = HorizonScene.event(c, all[i], i % 4, 4, 440, 440);
            save("scene" + i, b);
            assertEquals(i == 6 ? 1 : 0, HorizonScene.when(c, all[i]).matches("[A-Z][a-z]{2} .*") ? 1 : 0); // the weekday only tomorrow
            assertEquals("square in a stack", 255, Color.alpha(b.getPixel(1, 1)));
            assertEquals("round alone", 0, HorizonScene.event(c, all[i], 0, 1, 440, 440).getPixel(1, 1));
            assertEquals(255, Color.alpha(b.getPixel(220, 220)));
        }
        save("wide", HorizonScene.event(c, all[0], 0, 3, 960, 440));
        save("quiet", HorizonScene.quiet("Quiet sky", "Nothing special coming up", "Sunset 5:28 PM", 440, 440));
        // The bow is a half circle: as high above the horizon as it reaches to each side, red outside.
        Bitmap bow = HorizonScene.event(c, all[0], 0, 1, 1560, 1560);
        assertEquals(0xFFE24B4A, bow.getPixel(780, 1060 - 500));
        assertEquals(0xFFE24B4A, bow.getPixel(280, 1050));
        assertEquals(0xFFE24B4A, bow.getPixel(1280, 1050));
    }

    private View widget() {
        AppWidgetManager manager = AppWidgetManager.getInstance(c);
        int id = shadowOf(manager).createWidget(HorizonWidget.class, R.layout.horizon_widget);
        HorizonWidget.update(c);
        View v = HorizonWidget.views(c, id, null).apply(c, new android.appwidget.AppWidgetHostView(c));
        lay(v, 468, 468);
        return v;
    }

    private static Bitmap picture(View v) {
        Bitmap b = Bitmap.createBitmap(v.getWidth(), v.getHeight(), Bitmap.Config.ARGB_8888);
        v.draw(new Canvas(b));
        return b;
    }

    @Test
    public void severalEventsAreCardsToTurn() throws Exception {
        plan(soon("rainbow", 20, 0).put("look_deg", 62), soon("lightning", 60, 1), soon("stars", 300, 0));
        View v = widget();
        StackView cards = v.findViewById(R.id.horizon_cards);
        assertEquals(View.VISIBLE, cards.getVisibility());
        assertEquals(View.GONE, v.findViewById(R.id.horizon_single).getVisibility());
        assertEquals(3, cards.getCount());
        String said = String.valueOf(cards.getAdapter().getView(1, null, cards).findViewById(R.id.horizon_scene).getContentDescription());
        assertTrue(said, said.contains("Hill house") && said.endsWith("2 of 3"));
        save("stack0", picture(v));
        v.findViewById(R.id.horizon_next).performClick();
        List<Intent> sent = shadowOf((Application) c).getBroadcastIntents();
        Intent turn = sent.get(sent.size() - 1);
        assertEquals(HorizonWidget.ACTION_TURN, turn.getAction());
        assertTrue(turn.getBooleanExtra(HorizonWidget.EXTRA_NEXT, false));
        assertEquals(0, cards.getDisplayedChild());
        cards.showNext();
        assertEquals(1, cards.getDisplayedChild());
    }

    /** A forecast of two days from last midnight: {@code rain} mm/h all day, 10 to 20 degrees. */
    private static JSONObject point(double rain, double cloud) throws Exception {
        java.text.SimpleDateFormat iso = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", java.util.Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        JSONArray hours = new JSONArray();
        for (int i = 0; i < 48; i++) {
            hours.put(new JSONObject().put("time", iso.format(new java.util.Date(today(0, 0) + i * 60 * MIN)))
                .put("t2", i % 24 == 14 ? 20.4 : 10).put("rh2", 60).put("precip", rain).put("cloud", cloud)
                .put("vis", JSONObject.NULL).put("cape", JSONObject.NULL));
        }
        return new JSONObject().put("hours", hours);
    }

    private void forecast(JSONArray... days) {
        SkyAlerts.prefs(c).edit().putString("forecast", new JSONArray(List.of(days)).toString()).commit();
    }

    @Test
    public void everyPlaceHasTomorrowsWeatherFirst() throws Exception {
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Kolkata"));
        plan(soon("rainbow", 20, 0).put("look_deg", 62));
        forecast(HorizonForecast.days(point(0, 5), 28.61, 77.21), HorizonForecast.days(point(0.6, 90), 30.45, 78.08));
        View v = widget();
        StackView cards = v.findViewById(R.id.horizon_cards);
        assertEquals(3, cards.getCount());
        String[] said = new String[3];
        for (int i = 0; i < 3; i++) {
            said[i] = String.valueOf(cards.getAdapter().getView(i, null, cards).findViewById(R.id.horizon_scene).getContentDescription());
        }
        assertEquals("Home. Tomorrow: Sunny, 10\u00b0 \u2013 20\u00b0. 1 of 3", said[0]);
        assertEquals("Hill house. Tomorrow: Rain, 10\u00b0 \u2013 20\u00b0  \u00b7  14 mm. 2 of 3", said[1]);
        assertTrue(said[2], said[2].contains("rainbow"));
        for (int[] size : new int[][] { { 156, 156 }, { 330, 156 }, { 156, 260 }, { 110, 110 } }) {
            frontCardFillsTheWidget(size[0], size[1]);
        }
    }

    private void frontCardFillsTheWidget(int wide, int high) throws Exception {
        android.os.Bundle o = new android.os.Bundle();
        o.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, wide);
        o.putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, high);
        View v = HorizonWidget.views(c, 1, o).apply(c, new android.appwidget.AppWidgetHostView(c));
        lay(v, wide * 3, high * 3);
        StackView cards = v.findViewById(R.id.horizon_cards);
        save("stack" + wide + "x" + high, picture(v));
        View frame = null; // the card on top
        StringBuilder all = new StringBuilder();
        for (int i = 0; i < cards.getChildCount(); i++) {
            View child = cards.getChildAt(i);
            all.append(child).append(" alpha ").append(child.getAlpha()).append('\n');
            if (child instanceof android.widget.FrameLayout && child.getVisibility() == View.VISIBLE && child.getAlpha() > 0) frame = child;
        }
        assertTrue(all.toString(), frame != null);
        // Where it is drawn: the frame, moved by the stack.
        assertEquals("left", 0, frame.getX() + frame.getPaddingLeft(), 1.5);
        assertEquals("top", 0, frame.getY() + frame.getPaddingTop(), 1.5);
        assertEquals("right", v.getWidth(), frame.getX() + frame.getWidth() - frame.getPaddingRight(), 1.5);
        assertEquals("bottom", v.getHeight(), frame.getY() + frame.getHeight() - frame.getPaddingBottom(), 1.5);
        // Down brings the next card, up the one before.
        int first = cards.getDisplayedChild();
        swipe(cards, 1);
        assertEquals((first + 1) % 3, cards.getDisplayedChild());
        swipe(cards, -1);
        assertEquals(first, cards.getDisplayedChild());
    }

    private static void swipe(View v, int down) {
        long t = android.os.SystemClock.uptimeMillis();
        float x = v.getWidth() / 2f, y = v.getHeight() / 2f, far = v.getHeight() * 0.45f * down;
        for (int i = 0; i <= 10; i++) {
            int what = i == 0 ? android.view.MotionEvent.ACTION_DOWN : i == 10 ? android.view.MotionEvent.ACTION_UP : android.view.MotionEvent.ACTION_MOVE;
            v.dispatchTouchEvent(android.view.MotionEvent.obtain(t, t + i * 16, what, x, y + far * Math.min(i, 9) / 9, 0));
        }
        shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(1));
    }

    private static void lay(View v, int wide, int high) {
        for (int i = 0; i < 2; i++) {
            v.measure(View.MeasureSpec.makeMeasureSpec(wide, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(high, View.MeasureSpec.EXACTLY));
            v.layout(0, 0, wide, high);
            shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(1));
        }
    }

    @Test
    public void quietDaysStillShowTheWeather() throws Exception {
        plan();
        forecast(HorizonForecast.days(point(0, 50), 28.61, 77.21));
        View v = widget();
        String said = String.valueOf(v.findViewById(R.id.horizon_single).getContentDescription());
        assertTrue(said, said.startsWith("Home. Tomorrow: Partly cloudy"));
        v.findViewById(R.id.horizon_single).performClick();
        JSONObject open = new JSONObject(shadowOf((Application) c).getNextStartedActivity().getStringExtra(SkyAlerts.EXTRA_ALERT));
        assertEquals("forecast", open.getString("type"));
        assertEquals(28.61, open.getDouble("lat"), 1e-9);
        // Tomorrow is not out yet: today, and it says so. Half a night is no day.
        JSONObject half = point(0, 5);
        while (half.getJSONArray("hours").length() > 29) half.getJSONArray("hours").remove(29);
        forecast(HorizonForecast.days(half, 28.61, 77.21));
        assertEquals("Today", HorizonForecast.cards(c).get(0).getString("when"));
    }

    @Test
    public void allCardsFitInOneUpdate() throws Exception {
        plan(soon("rainbow", 20, 0), soon("lightning", 60, 1), soon("stars", 90, 0), soon("sunset", 95, 0));
        JSONArray days = HorizonForecast.days(point(0, 50), 28.61, 77.21);
        forecast(days, days, days, days, days, days, days, days);
        android.os.Bundle wide = new android.os.Bundle();
        wide.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 380);
        wide.putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 160);
        RemoteViews all = HorizonWidget.views(c, 1, wide);
        long bytes = ((Number) RemoteViews.class.getMethod("estimateMemoryUsage").invoke(all)).longValue(); // hidden, but what the system checks
        android.util.DisplayMetrics d = c.getResources().getDisplayMetrics();
        assertTrue("" + bytes, bytes < 6L * d.widthPixels * d.heightPixels);
    }

    @Test
    public void drawsEveryWeather() throws Exception {
        String[] kinds = { "clear", "mostly-clear", "partly-cloudy", "mostly-cloudy", "overcast", "haze", "fog", "drizzle", "rain", "heavy-rain", "snow", "thunder" };
        for (int i = 0; i < kinds.length; i++) {
            JSONObject e = new JSONObject().put("type", "forecast").put("kind", kinds[i]).put("label", kinds[i]).put("when", "Tomorrow")
                .put("name", "Hill house").put("lo", 11.6).put("hi", 27.2).put("rain", i > 6 ? 6 : 0);
            Bitmap b = HorizonScene.event(c, e, 1, 4, 440, 440);
            save("weather" + (char) ('a' + i), b);
            assertEquals(255, Color.alpha(b.getPixel(220, 220)));
        }
    }

    @Test
    public void oldAndroidGetsTheSameCards() throws Exception {
        plan(soon("rainbow", 20, 0), soon("lightning", 60, 1));
        HorizonCards.Factory f = new HorizonCards.Factory(c, new int[] { 200, 200 });
        f.onDataSetChanged();
        assertEquals(2, f.getCount());
        assertTrue(f.getViewAt(1) != null && f.getViewAt(2) == null);
    }

    @Test
    public void oneEventOpensOnTap() throws Exception {
        plan(soon("rainbow", 20, 0));
        View v = widget();
        assertEquals(View.GONE, v.findViewById(R.id.horizon_cards).getVisibility());
        v.findViewById(R.id.horizon_single).performClick();
        Intent open = shadowOf((Application) c).getNextStartedActivity();
        assertEquals(MainActivity.class.getName(), open.getComponent().getClassName());
        assertEquals("rainbow", new JSONObject(open.getStringExtra(SkyAlerts.EXTRA_ALERT)).getString("type"));
    }

    @Test
    public void whatIsOverGoesAndQuietDaysSaySo() throws Exception {
        plan(soon("rainbow", -40, 0), soon("stars", 60, 0));
        assertEquals(1, HorizonWidget.coming(c).size());
        widget();
        // A redraw is due when the stars end.
        boolean due = false;
        for (Object a : shadowOf((AlarmManager) c.getSystemService(Context.ALARM_SERVICE)).getScheduledAlarms()) {
            org.robolectric.shadows.ShadowAlarmManager.ScheduledAlarm s = (org.robolectric.shadows.ShadowAlarmManager.ScheduledAlarm) a;
            due |= SkyAlerts.ACTION_REDRAW.equals(shadowOf(s.operation).getSavedIntent().getAction());
        }
        assertTrue(due);
        plan();
        String said = String.valueOf(widget().findViewById(R.id.horizon_single).getContentDescription());
        assertTrue(said, said.startsWith("Quiet sky") && said.contains("Sunset 5:28"));
        SkyAlerts.configure(c, null, "[]");
        said = String.valueOf(widget().findViewById(R.id.horizon_single).getContentDescription());
        assertTrue(said, said.contains("Turn on Sky Alerts"));
        assertNotEquals("", said);
    }
}
