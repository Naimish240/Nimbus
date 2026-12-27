package com.nimbus.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.text.format.DateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import org.json.JSONObject;

/**
 * One card of the horizon widget: the sky as seen from the place, facing the way to look. Drawn in units
 * of 1/156 of the height, so a wider widget shows a wider view. A tall one shows more sky and ground.
 */
final class HorizonScene {

    private static final float UNITS = 156, HORIZON = 106;
    private static final int LAND = 0xFF04342C, PALE = 0xFFF1F4FB;
    private static final String[] COMPASS = { "N", "NE", "E", "SE", "S", "SW", "W", "NW" };
    private static final int[] BOW = { 0xFFE24B4A, 0xFFEF9F27, 0xFFFAC775, 0xFF97C459, 0xFF85B7EB, 0xFF7F77DD };

    private final Bitmap out;
    private final float scale, above;
    private final Canvas canvas;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final float w, mid;
    private boolean paleGround;
    private JSONObject shown;

    private HorizonScene(Bitmap out, boolean round) {
        this.out = out;
        scale = Math.min(out.getHeight() / UNITS, out.getWidth() / (0.9f * UNITS));
        above = (out.getHeight() / scale - UNITS) / 2;
        w = out.getWidth() / scale;
        mid = w / 2;
        canvas = new Canvas(out);
        canvas.scale(scale, scale);
        if (round) {
            Path card = new Path();
            card.addRoundRect(new RectF(0, 0, w, UNITS + 2 * above), 18, 18, Path.Direction.CW);
            canvas.clipPath(card);
        }
        canvas.translate(0, above);
    }

    /** Carries the top of the sky and the foot of the ground on to the edges of a tall card. */
    private void extend() {
        if (above * scale < 1) return;
        int x = out.getWidth() / 2;
        int sky = out.getPixel(x, Math.round((above + 1) * scale)), ground = out.getPixel(x, Math.round((above + UNITS - 1) * scale));
        band(-above, 0.5f, sky);
        band(UNITS - 0.5f, UNITS + above, ground);
    }

    /** The card of an event, {@code index} of {@code count}. In a stack it is square: a round corner would show the next one. */
    static Bitmap event(Context c, JSONObject e, int index, int count, int width, int height) {
        Bitmap out = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        HorizonScene s = new HorizonScene(out, count == 1);
        s.sky(e);
        s.extend();
        s.heading(when(c, e), e.optString("label"));
        s.shown = e;
        s.ground(forecast(e) ? HorizonForecast.numbers(e) : facing(e), e.optString("name"));
        s.dots(index, count);
        return out;
    }

    /** The card for when nothing is coming up. */
    static Bitmap quiet(String title, String text, String foot, int width, int height) {
        Bitmap out = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        HorizonScene s = new HorizonScene(out, true);
        s.fill(0xFF0C447C);
        s.disc(s.mid + 38, 74, 11, 0xFFFAC775);
        s.streak(s.mid - 54, s.mid - 20, 80, 0xFFB5D4F4);
        s.streak(s.mid - 42, s.mid - 2, 88, 0xFFB5D4F4);
        s.hills();
        s.extend();
        s.heading(title, text);
        s.text(foot, s.mid, 130, 12, PALE, false, Paint.Align.CENTER);
        return out;
    }

    // ---------------------------------------------------------------- words

    private static boolean forecast(JSONObject e) {
        return HorizonForecast.TYPE.equals(e.optString("type"));
    }

    /** "5:27 PM", "6 \u2013 8 PM", with the weekday when it is not today. */
    static String when(Context c, JSONObject e) {
        if (forecast(e)) return e.optString("when");
        long start = e.optLong("start_ms"), end = e.optLong("end_ms"), now = System.currentTimeMillis();
        String type = e.optString("type");
        long from = type.equals("lightning") || type.equals("stars") ? start : e.optLong("time_ms");
        String text;
        if (from == start) {
            text = start <= now ? "Until " + clock(c, end, true) : span(c, start, end);
        } else {
            text = clock(c, from, true);
        }
        return from <= now || format("yyMMdd", from).equals(format("yyMMdd", now)) ? text : format("EEE", from) + " " + text;
    }

    private static String span(Context c, long start, long end) {
        boolean half = format("a", start).equals(format("a", end)); // "6 - 8 PM", but "9 PM - 2 AM"
        return clock(c, start, !half) + "\u2013" + clock(c, end, true);
    }

    private static String clock(Context c, long t, boolean half) {
        if (DateFormat.is24HourFormat(c)) return format("HH:mm", t);
        Calendar at = Calendar.getInstance();
        at.setTimeInMillis(t);
        return format((at.get(Calendar.MINUTE) == 0 ? "h" : "h:mm") + (half ? " a" : ""), t);
    }

    private static String format(String pattern, long t) {
        return new java.text.SimpleDateFormat(pattern, Locale.getDefault()).format(new Date(t));
    }

    private static boolean looks(JSONObject e) {
        return !e.isNull("look_deg");
    }

    /** The line on the ground: null where the compass goes. */
    private static String facing(JSONObject e) {
        if (looks(e)) return null;
        switch (e.optString("type")) {
            case "stars":
                return e.optInt("moon_pct") > 0 ? "Moon " + e.optInt("moon_pct") + "% lit" : "Moon is down";
            case "lightning":
                return "Around you";
            case "cloud_sea":
                return "Look below you";
            default:
                return "Best from above";
        }
    }

    /** What a screen reader says. */
    static String describe(Context c, JSONObject e) {
        String name = e.optString("name");
        if (forecast(e)) {
            return (name.isEmpty() ? "" : name + ". ") + when(c, e) + ": " + e.optString("label") + ", " + HorizonForecast.numbers(e);
        }
        String facing = facing(e);
        if (looks(e)) facing = "Look " + COMPASS[eighth(e.optInt("look_deg"))];
        return e.optString("label") + ", " + when(c, e) + (name.isEmpty() ? "" : ", " + name) + ". " + facing;
    }

    private static int eighth(int deg) {
        return Math.round(((deg % 360 + 360) % 360) / 45f) % 8;
    }

    // ---------------------------------------------------------------- drawing

    private void sky(JSONObject e) {
        switch (e.optString("type")) {
            case HorizonForecast.TYPE:
                weather(e.optString("kind"));
                break;
            case "rainbow":
                fill(0xFF0C447C);
                band(78, HORIZON + 2, 0xFF185FA5);
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(4.2f);
                // Always a clean half circle, standing on the horizon.
                for (int i = 0; i < BOW.length; i++) {
                    paint.setColor(BOW[i]);
                    float r = 50 - 4 * i;
                    canvas.drawArc(new RectF(mid - r, HORIZON - r, mid + r, HORIZON + r), 180, 180, false, paint);
                }
                paint.setStyle(Paint.Style.FILL);
                band(HORIZON - 0.5f, UNITS, LAND);
                break;
            case "lightning":
                fill(0xFF26215C);
                canvas.save();
                canvas.translate(0, 5);
                storm();
                canvas.restore();
                hills();
                break;
            case "stars":
                fill(0xFF042C53);
                stars(e.optInt("moon_pct"));
                if (e.optInt("moon_pct") > 0) moon(e.optInt("moon_pct") / 100f, e.optBoolean("moon_waxing") == e.optDouble("lat") >= 0);
                hills();
                break;
            case "valley_fog":
                fill(0xFF378ADD);
                band(84, HORIZON, 0xFF85B7EB);
                ridge(94, 24, 0xFF0F6E56);
                fog(96, 0xFFEFEFEF);
                ridge(110, 7, LAND);
                fog(106, 0xFFD1D1D1);
                break;
            case "cloud_sea":
                fill(0xFF185FA5);
                peak(mid - 32, 72, 26);
                peak(mid + 40, 62, 32);
                fog(104, 0xFFEFEFEF);
                break;
            default: // sunrise, sunset
                String tone = e.optString("tone");
                boolean pink = !tone.equals("golden"), golden = !tone.equals("pink");
                fill(e.optString("type").equals("sunrise") ? 0xFF3C3489 : 0xFF26215C);
                band(60, 84, pink ? 0xFF993556 : 0xFF854F0B);
                band(84, 110, golden ? 0xFFEF9F27 : 0xFFED93B1);
                disc(mid, HORIZON - 5, 13, 0xFFFAEEDA);
                int cloud = pink ? 0xFFF4C0D1 : 0xFFFAC775;
                streak(mid - 62, mid - 18, 68, cloud);
                streak(mid - 44, mid + 12, 76, cloud);
                streak(mid + 26, mid + 62, 72, cloud);
                hills();
        }
    }

    /** A day's weather, in the same landscape. */
    private void weather(String kind) {
        switch (kind) {
            case "clear":
            case "mostly-clear":
            case "partly-cloudy":
                fill(0xFF185FA5);
                band(84, HORIZON + 2, 0xFF378ADD);
                disc(mid, 74, 19, 0xFF4F93D6);
                disc(mid, 74, 14, 0xFFFAC775);
                if (kind.equals("mostly-clear")) {
                    streak(mid - 58, mid - 26, 70, 0xFFE6F1FB);
                    streak(mid + 24, mid + 60, 82, 0xFFE6F1FB);
                } else if (kind.equals("partly-cloudy")) {
                    cloud(mid + 14, 84, 0.8f, 0xFFF1F4FB);
                }
                hills();
                break;
            case "mostly-cloudy":
            case "overcast":
                fill(0xFF35597F);
                band(84, HORIZON + 2, 0xFF5F86AD);
                if (kind.equals("mostly-cloudy")) disc(mid + 30, 64, 12, 0xFFFAC775);
                cloud(mid - 28, 78, 0.8f, 0xFFB4C4D6);
                cloud(mid + 18, 86, 1, 0xFFDCE4EE);
                hills();
                break;
            case "fog":
            case "haze":
                boolean fog = kind.equals("fog");
                fill(fog ? 0xFF5F86AD : 0xFF8A6A45);
                disc(mid, 72, 13, fog ? 0xFFD9E4EF : 0xFFF5D9A6);
                hills();
                for (int i = 0; i < 3; i++) {
                    float x = mid + (i % 2 == 0 ? -10 : 10);
                    streak(x - 44, x + 44, 78 + 9 * i, fog ? 0xFFDCE4EE : 0xFFE3C79B);
                }
                break;
            case "thunder":
                fill(0xFF26215C);
                canvas.save();
                canvas.translate(0, 5);
                storm();
                canvas.restore();
                hills();
                break;
            default: // drizzle, rain, heavy-rain, snow
                boolean snow = kind.equals("snow");
                fill(snow ? 0xFF4A6C92 : 0xFF23405F);
                int drops = kind.equals("drizzle") ? 5 : kind.equals("heavy-rain") ? 11 : 8;
                for (int i = 0; i < drops; i++) {
                    float x = mid + (i - (drops - 1) / 2f) * 74 / drops, y = 86 + i * 5 % 9;
                    if (snow) {
                        disc(x, y + 3, 1.8f, 0xFFFFFFFF);
                    } else {
                        paint.setColor(0xFF85B7EB);
                        paint.setStrokeWidth(2);
                        canvas.drawLine(x + 2, y - 4, x - 2, y + 9, paint);
                    }
                }
                cloud(mid, 82, 1.1f, snow ? 0xFFDCE4EE : 0xFF9AAABD);
                hills();
        }
    }

    /** About 60 wide and 26 high at size 1, standing on {@code base}. */
    private void cloud(float x, float base, float size, int colour) {
        disc(x - 16 * size, base - 9 * size, 9 * size, colour);
        disc(x - 2 * size, base - 15 * size, 13 * size, colour);
        disc(x + 15 * size, base - 10 * size, 10 * size, colour);
        paint.setColor(colour);
        canvas.drawRoundRect(new RectF(x - 28 * size, base - 13 * size, x + 28 * size, base), 6.5f * size, 6.5f * size, paint);
    }

    private void storm() {
        paint.setColor(0xFF85B7EB);
        paint.setStrokeWidth(2);
        for (int i = 0; i < 4; i++) canvas.drawLine(mid - 36 + i * 10, 80, mid - 40 + i * 10, 98, paint);
        bolt(mid + 4, 76, 1f, 0xFFFAC775);
        bolt(mid + 32, 76, 0.7f, 0xFFFAEEDA);
        disc(mid - 32, 68, 13, 0xFF6B6B78);
        disc(mid - 8, 62, 17, 0xFF6B6B78);
        disc(mid + 20, 64, 16, 0xFF6B6B78);
        disc(mid + 42, 70, 11, 0xFF6B6B78);
        paint.setColor(0xFF6B6B78);
        canvas.drawRoundRect(new RectF(mid - 45, 66, mid + 53, 81), 7, 7, paint);
    }

    private void bolt(float x, float y, float size, int colour) {
        Path p = new Path();
        p.moveTo(x + 4 * size, y);
        p.lineTo(x - 8 * size, y + 18 * size);
        p.lineTo(x, y + 18 * size);
        p.lineTo(x - 6 * size, y + 33 * size);
        p.lineTo(x + 11 * size, y + 12 * size);
        p.lineTo(x + 3 * size, y + 12 * size);
        p.lineTo(x + 11 * size, y);
        p.close();
        paint.setColor(colour);
        canvas.drawPath(p, paint);
    }

    /** The brighter the moon, the fewer. The same sky every time. */
    private void stars(int moonPct) {
        java.util.Random random = new java.util.Random(7);
        int n = Math.round((54 - 0.38f * moonPct) * w / UNITS);
        for (int i = 0; i < n; i++) {
            disc(4 + random.nextFloat() * (w - 8), 54 + random.nextFloat() * 48, 0.6f + random.nextFloat() * 1.2f, 0xFFE6F1FB);
        }
    }

    /** At its phase: a half disc, and the edge of the light as half an ellipse. */
    private void moon(float lit, boolean right) {
        float x = mid + 44, y = 72, r = 11;
        disc(x, y, r + 1.5f, 0xFF042C53);
        disc(x, y, r, 0xFF0C447C);
        RectF disc = new RectF(x - r, y - r, x + r, y + r);
        Path light = new Path();
        light.addArc(disc, right ? -90 : 90, 180);
        float edge = Math.abs(1 - 2 * lit) * r;
        Path ellipse = new Path();
        ellipse.addOval(new RectF(x - edge, y - r, x + edge, y + r), Path.Direction.CW);
        light.op(ellipse, lit > 0.5f ? Path.Op.UNION : Path.Op.DIFFERENCE);
        paint.setColor(0xFFFAEEDA);
        canvas.drawPath(light, paint);
    }

    private void hills() {
        Path p = new Path();
        p.moveTo(0, HORIZON);
        p.quadTo(w * 0.22f, HORIZON - 10, w * 0.45f, HORIZON);
        p.quadTo(w * 0.72f, HORIZON - 9, w, HORIZON);
        p.lineTo(w, UNITS);
        p.lineTo(0, UNITS);
        p.close();
        paint.setColor(LAND);
        canvas.drawPath(p, paint);
    }

    private void ridge(float base, float rise, int colour) {
        Path p = new Path();
        p.moveTo(0, base - rise * 0.7f);
        p.quadTo(w * 0.25f, base - rise * 1.6f, w * 0.5f, base);
        p.quadTo(w * 0.78f, base - rise * 2f, w, base - rise * 0.6f);
        p.lineTo(w, UNITS);
        p.lineTo(0, UNITS);
        p.close();
        paint.setColor(colour);
        canvas.drawPath(p, paint);
    }

    private void peak(float x, float top, float half) {
        Path p = new Path();
        p.moveTo(x - half, 118);
        p.lineTo(x, top);
        p.lineTo(x + half, 118);
        p.close();
        paint.setColor(LAND);
        canvas.drawPath(p, paint);
    }

    /** Cloud from above, down to the foot of the card. */
    private void fog(float top, int colour) {
        for (float x = -6; x < w + 16; x += 22) disc(x + 4, top + 7, 14, colour);
        band(top + 6, UNITS, colour);
        paleGround = true;
    }

    private void fill(int colour) {
        band(0, UNITS, colour);
    }

    private void band(float top, float bottom, int colour) {
        paint.setColor(colour);
        canvas.drawRect(0, top, w, bottom, paint);
    }

    private void disc(float x, float y, float r, int colour) {
        paint.setColor(colour);
        canvas.drawCircle(x, y, r, paint);
    }

    private void streak(float from, float to, float y, int colour) {
        paint.setColor(colour);
        canvas.drawRoundRect(new RectF(from, y - 2.2f, to, y + 2.2f), 2.2f, 2.2f, paint);
    }

    private void heading(String time, String label) {
        text(time, mid, 30, 18, PALE, true, Paint.Align.CENTER);
        text(label, mid, 45, 12, PALE, false, Paint.Align.CENTER);
    }

    private void ground(String line, String name) {
        // On fog the words are dark.
        int strong = paleGround ? 0xFF2C2C2C : PALE;
        boolean named = !name.isEmpty();
        float y = named ? 122 : 129;
        if (line != null) {
            text(line, mid, y, forecast(shown) ? 14 : 12, strong, true, Paint.Align.CENTER);
        } else {
            int to = eighth(shown.optInt("look_deg"));
            text(COMPASS[to], mid, y, 13, strong, true, Paint.Align.CENTER);
            text(COMPASS[(to + 7) % 8], mid - 48, y, 11, 0xFF9FE1CB, false, Paint.Align.CENTER);
            text(COMPASS[(to + 1) % 8], mid + 48, y, 11, 0xFF9FE1CB, false, Paint.Align.CENTER);
        }
        if (named) text(name, mid, 137, 11, strong, false, Paint.Align.CENTER);
    }

    private void dots(int index, int count) {
        if (count < 2) return;
        // Down the right side, as the cards move: a long one for the current card.
        float step = Math.min(8, 88f / count), thick = Math.min(4, step * 0.6f), y = 78 - (step * count + step) / 2;
        for (int i = 0; i < count; i++) {
            float high = i == index ? step + thick : thick;
            paint.setColor(PALE);
            paint.setAlpha(i == index ? 255 : 130);
            canvas.drawRoundRect(new RectF(w - 9, y, w - 9 + thick, y + high), thick / 2, thick / 2, paint);
            y += i == index ? 2 * step : step;
        }
        paint.setAlpha(255);
    }

    /** One line, made smaller if it does not fit. */
    private void text(String text, float x, float y, float size, int colour, boolean strong, Paint.Align align) {
        paint.setTypeface(Typeface.create("sans-serif-medium", strong ? Typeface.BOLD : Typeface.NORMAL));
        paint.setTextSize(size);
        float room = w - 28, wide = paint.measureText(text);
        if (wide > room) paint.setTextSize(size * room / wide);
        paint.setTextAlign(align);
        paint.setColor(colour);
        canvas.drawText(text, x, y, paint);
    }
}
