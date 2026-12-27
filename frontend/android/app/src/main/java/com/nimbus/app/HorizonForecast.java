package com.nimbus.app;

import android.content.Context;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.TreeMap;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The widget's everyday card: the weather of tomorrow at each place, from the hourly forecast that the
 * app's forecast screen shows (GET /forecasts/point). The day is summed up as in src/lib/conditions.ts,
 * so that both say the same.
 */
final class HorizonForecast {

    static final String TYPE = "forecast";
    /** Fewer hours than this would pass off a night or a morning as the whole day. */
    private static final double MIN_HOURS = 12;
    private static final double MAX_STEP_H = 3;
    /** From harmless to severe. */
    private static final List<String> SEVERITY = Arrays.asList("clear", "mostly-clear", "partly-cloudy", "mostly-cloudy",
        "overcast", "haze", "fog", "drizzle", "rain", "snow", "heavy-rain", "thunder");

    private HorizonForecast() {}

    /** The places in the request for the plan, as {lat, lon}, in its order. */
    static List<double[]> places(String url) {
        List<double[]> out = new ArrayList<>();
        int from = url.indexOf("places=");
        if (from < 0) return out;
        for (String p : url.substring(from + 7).split("&")[0].split(";")) {
            String[] v = p.split(",");
            try {
                out.add(new double[] { Double.parseDouble(v[0]), Double.parseDouble(v[1]) });
            } catch (NumberFormatException | ArrayIndexOutOfBoundsException e) {
                out.add(null); // keeps the numbers of the others
            }
        }
        return out;
    }

    /** One entry per local day that the forecast covers well enough. */
    static JSONArray days(JSONObject point, double lat, double lon) throws JSONException {
        JSONArray hours = point.getJSONArray("hours");
        long[] at = new long[hours.length()];
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        try {
            for (int i = 0; i < at.length; i++) at[i] = iso.parse(hours.getJSONObject(i).getString("time")).getTime();
        } catch (ParseException e) {
            throw new JSONException("Unreadable time: " + e.getMessage());
        }
        Map<String, Day> byDay = new TreeMap<>();
        for (int i = 0; i < at.length; i++) {
            long gap = i > 0 ? at[i] - at[i - 1] : at.length > 1 ? at[1] - at[0] : 3_600_000;
            String key = key(at[i]);
            if (!byDay.containsKey(key)) byDay.put(key, new Day());
            byDay.get(key).add(hours.getJSONObject(i), Math.min(MAX_STEP_H, gap / 3_600_000.0), sunElevation(at[i], lat, lon) < -0.833);
        }
        JSONArray out = new JSONArray();
        for (Map.Entry<String, Day> d : byDay.entrySet()) {
            if (d.getValue().hours < MIN_HOURS || Double.isInfinite(d.getValue().hi)) continue;
            out.put(d.getValue().sum().put("day", d.getKey()).put("lat", lat).put("lon", lon));
        }
        return out;
    }

    /** A card for each place: tomorrow, or today while tomorrow's forecast is not out yet. */
    static List<JSONObject> cards(Context c) {
        List<JSONObject> out = new ArrayList<>();
        Calendar next = Calendar.getInstance();
        String today = key(next.getTimeInMillis());
        next.add(Calendar.DATE, 1);
        String tomorrow = key(next.getTimeInMillis());
        try {
            JSONArray places = new JSONArray(SkyAlerts.prefs(c).getString("forecast", "[]"));
            JSONArray names = new JSONArray(SkyAlerts.prefs(c).getString("names", "[]"));
            for (int i = 0; i < places.length(); i++) {
                JSONArray days = places.optJSONArray(i);
                JSONObject best = null;
                for (int k = 0; days != null && k < days.length(); k++) {
                    String day = days.getJSONObject(k).getString("day");
                    if (day.equals(tomorrow) || day.equals(today) && best == null) best = days.getJSONObject(k);
                }
                if (best == null) continue;
                out.add(best.put("type", TYPE).put("place", i).put("name", names.optString(i, ""))
                    .put("when", best.getString("day").equals(tomorrow) ? "Tomorrow" : "Today"));
            }
        } catch (JSONException e) {
            // Nothing usable stored: the next fetch replaces it.
        }
        return out;
    }

    static long midnight() {
        Calendar t = Calendar.getInstance();
        t.add(Calendar.DATE, 1);
        t.set(Calendar.HOUR_OF_DAY, 0);
        t.set(Calendar.MINUTE, 0);
        t.set(Calendar.SECOND, 0);
        return t.getTimeInMillis();
    }

    /** "12\u00b0 \u2013 27\u00b0", with the rain when there is some. */
    static String numbers(JSONObject e) {
        double rain = e.optDouble("rain");
        return Math.round(e.optDouble("lo")) + "\u00b0 \u2013 " + Math.round(e.optDouble("hi")) + "\u00b0"
            + (rain >= 0.5 ? "  \u00b7  " + Math.round(rain) + " mm" : "");
    }

    private static String key(long t) {
        return new SimpleDateFormat("yyyyMMdd", Locale.US).format(new Date(t));
    }

    private static final class Day {
        double hours, rain, hi = Double.NEGATIVE_INFINITY, lo = Double.POSITIVE_INFINITY;
        private final Map<String, Double> daylight = new HashMap<>(), all = new HashMap<>();
        private final Map<String, String> words = new HashMap<>();

        void add(JSONObject h, double span, boolean night) {
            hours += span;
            rain += h.optDouble("precip", 0) * span;
            double t = h.optDouble("t2");
            if (!Double.isNaN(t)) {
                hi = Math.max(hi, t);
                lo = Math.min(lo, t);
            }
            String[] is = condition(h);
            if (!night) daylight.merge(is[0], span, Double::sum);
            all.merge(is[0], span, Double::sum);
            // Fog and mist share a kind: the first one by day names it, as in the app.
            if (!night && !words.containsKey("day " + is[0])) words.put("day " + is[0], is[1]);
            if (!words.containsKey(is[0])) words.put(is[0], is[1]);
        }

        JSONObject sum() throws JSONException {
            // The worst that lasts two hours: one wet hour does not make a rainy day.
            Map<String, Double> pool = daylight.isEmpty() ? all : daylight;
            String kind = null, longest = null;
            for (String k : SEVERITY) {
                if (!pool.containsKey(k)) continue;
                if (pool.get(k) >= 2) kind = k;
                if (longest == null || pool.get(k) > pool.get(longest)) longest = k;
            }
            if (kind == null) kind = longest;
            String text = words.get("day " + kind);
            return new JSONObject().put("kind", kind).put("label", text == null ? words.get(kind) : text)
                .put("hi", hi).put("lo", lo).put("rain", rain);
        }
    }

    private static double or(JSONObject h, String key, double missing) {
        double v = h.optDouble(key);
        return Double.isNaN(v) ? missing : v;
    }

    /** {kind, words} of an hour: conditionOf in src/lib/conditions.ts, as seen by day. */
    static String[] condition(JSONObject h) {
        double rain = or(h, "precip", 0), t = or(h, "t2", 10), cloud = or(h, "cloud", 0), vis = or(h, "vis", 50_000);
        boolean damp = or(h, "rh2", 50) >= 85;
        if (rain >= 0.1) {
            if (or(h, "cape", 0) >= 800 && rain >= 1) return new String[] { "thunder", "Thunderstorms" };
            if (t <= 1) return new String[] { "snow", rain >= 2 ? "Heavy snow" : "Snow" };
            if (rain >= 4) return new String[] { "heavy-rain", "Heavy rain" };
            return rain < 0.5 ? new String[] { "drizzle", "Light rain" } : new String[] { "rain", "Rain" };
        }
        if (vis < 5000) return damp ? new String[] { "fog", vis < 1000 ? "Fog" : "Mist" } : new String[] { "haze", "Haze" };
        if (cloud < 15) return new String[] { "clear", "Sunny" };
        if (cloud < 40) return new String[] { "mostly-clear", "Mostly sunny" };
        if (cloud < 70) return new String[] { "partly-cloudy", "Partly cloudy" };
        if (cloud < 90) return new String[] { "mostly-cloudy", "Mostly cloudy" };
        return new String[] { "overcast", "Overcast" };
    }

    /** Degrees; good to about half a degree. */
    private static double sunElevation(long ms, double lat, double lon) {
        Calendar utc = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
        utc.setTimeInMillis(ms);
        double hour = utc.get(Calendar.HOUR_OF_DAY) + utc.get(Calendar.MINUTE) / 60.0;
        double g = 2 * Math.PI / 365 * (utc.get(Calendar.DAY_OF_YEAR) - 1 + (hour - 12) / 24);
        double decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
            + 0.000907 * Math.sin(2 * g);
        double eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g)
            - 0.040849 * Math.sin(2 * g));
        double angle = Math.toRadians((hour * 60 + eqt + 4 * lon) / 4 - 180), phi = Math.toRadians(lat);
        return Math.toDegrees(Math.asin(Math.max(-1, Math.min(1,
            Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(angle)))));
    }
}
