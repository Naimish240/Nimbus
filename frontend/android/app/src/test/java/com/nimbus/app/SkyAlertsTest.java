package com.nimbus.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import androidx.test.core.app.ApplicationProvider;
import androidx.work.Configuration;
import androidx.work.WorkInfo;
import androidx.work.WorkManager;
import androidx.work.testing.WorkManagerTestInitHelper;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/** The whole path on a simulated Android: fetch, alarms, notification, tap, reboot. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, application = android.app.Application.class)
public class SkyAlertsTest {

    private static final long MIN = 60_000;
    private final Context c = ApplicationProvider.getApplicationContext();
    private final AlarmManager alarms = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
    private final NotificationManager shade = c.getSystemService(NotificationManager.class);
    private ServerSocket server;
    private volatile String answer;
    private volatile int code = 200;
    private volatile String asked;

    @Before
    public void start() throws Exception {
        WorkManagerTestInitHelper.initializeTestWorkManager(c, new Configuration.Builder().build());
        server = new ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"));
        new Thread(this::serve).start();
        SkyAlerts.configure(c, "http://127.0.0.1:" + server.getLocalPort() + "/alerts/notifications?lat=28.61", "[]");
    }

    @After
    public void stop() throws Exception {
        server.close();
    }

    /** A one-answer web server. */
    private void serve() {
        while (!server.isClosed()) {
            try (Socket s = server.accept()) {
                BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream()));
                asked = in.readLine();
                while (!in.readLine().isEmpty()) {}
                byte[] body = answer.getBytes(StandardCharsets.UTF_8);
                s.getOutputStream().write(("HTTP/1.1 " + code + " x\r\nContent-Length: " + body.length
                    + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                s.getOutputStream().write(body);
            } catch (Exception e) {
                // closed by the test
            }
        }
    }

    private static JSONObject alert(String id, long inMinutes) throws Exception {
        long at = System.currentTimeMillis() + inMinutes * MIN;
        return new JSONObject().put("id", id).put("title", "T " + id).put("body", "B")
            .put("at_ms", at).put("until_ms", at + 60 * MIN).put("lat", 28.61).put("lon", 77.21).put("time_ms", at);
    }

    private void plan(boolean ready, JSONObject... list) throws Exception {
        answer = new JSONObject().put("ready", ready).put("covered", true).put("notifications", new JSONArray(List.of(list)))
            .put("next_fetch_ms", System.currentTimeMillis() + 6 * 60 * MIN).toString();
        SkyAlerts.refresh(c);
    }

    private int scheduled() {
        return shadowOf(alarms).getScheduledAlarms().size();
    }

    private void fireNext() {
        Intent i = shadowOf(shadowOf(alarms).getNextScheduledAlarm().operation).getSavedIntent();
        new SkyAlertReceiver().onReceive(c, i);
    }

    @Test
    public void fetchesSchedulesAndShowsOnce() throws Exception {
        plan(true, alert("bow", 30), alert("sunset", 90));
        assertTrue(asked, asked.contains("lat=28.61&tz="));
        assertEquals(2, scheduled());
        fireNext();
        assertEquals(1, shadowOf(shade).size());
        Notification n = shadowOf(shade).getAllNotifications().get(0);
        assertEquals("T bow", n.extras.getString(Notification.EXTRA_TITLE));
        Intent tap = shadowOf(n.contentIntent).getSavedIntent();
        assertEquals(MainActivity.class.getName(), tap.getComponent().getClassName());
        assertEquals("bow", new JSONObject(tap.getStringExtra(SkyAlerts.EXTRA_ALERT)).getString("id"));
        // The next fetch still lists it: not announced twice.
        plan(true, alert("bow", 1), alert("sunset", 90));
        assertEquals(1, scheduled());
    }

    @Test
    public void placeNamesAreAddedOnThePhone() throws Exception {
        String url = SkyAlerts.prefs(c).getString("url", null);
        SkyAlerts.configure(c, url, "[\"Home\",\"Hills\"]");
        plan(true, alert("bow", 30).put("place", 1), alert("sunset", 90));
        assertFalse(asked, asked.contains("Hills"));
        JSONArray list = SkyAlerts.status(c).getJSONArray("notifications");
        assertEquals("T bow \u00b7 Hills", list.getJSONObject(0).getString("title"));
        assertEquals("T sunset", list.getJSONObject(1).getString("title"));
        SkyAlerts.configure(c, url, "[\"Home\",\"Cabin\"]");  // renamed: the old words go
        assertEquals(0, scheduled());
    }

    @Test
    public void newPlanReplacesTheOldOnlyWhenReady() throws Exception {
        plan(true, alert("bow", 30), alert("sunset", 90));
        plan(false);
        assertEquals(2, scheduled());
        plan(true, alert("storm", 60));
        assertEquals(1, scheduled());
    }

    @Test
    public void failedFetchKeepsThePlanAndReportsIt() throws Exception {
        plan(true, alert("bow", 30));
        code = 503;
        assertFails();
        assertEquals(1, scheduled());
        assertEquals("The server answered 503", SkyAlerts.status(c).getString("error"));
        code = 200;
        plan(true, alert("bow", 30));
        assertTrue(SkyAlerts.status(c).isNull("error"));
    }

    private void assertFails() {
        try {
            SkyAlerts.refresh(c);
        } catch (Exception e) {
            return;
        }
        throw new AssertionError("expected a failure");
    }

    @Test
    public void rebootSetsTheAlarmsAgain() throws Exception {
        plan(true, alert("bow", 30), alert("sunset", 90));
        for (Object a : shadowOf(alarms).getScheduledAlarms().toArray()) {
            alarms.cancel(((org.robolectric.shadows.ShadowAlarmManager.ScheduledAlarm) a).operation);
        }
        assertEquals(0, scheduled());
        new SkyAlertReceiver().onReceive(c, new Intent(Intent.ACTION_BOOT_COMPLETED));
        assertEquals(2, scheduled());
    }

    @Test
    public void anotherPlaceOrOffCancels() throws Exception {
        plan(true, alert("bow", 30));
        SkyAlerts.configure(c, "http://127.0.0.1:1/other?lat=1", "[]");
        assertEquals(0, scheduled());
        SkyAlerts.configure(c, null, "[]");
        assertTrue(SkyAlerts.status(c).isNull("url"));
        assertFalse(SkyAlerts.prefs(c).contains("plan"));
    }

    @Test
    public void workerQueuesTheNextFetch() throws Exception {
        plan(true, alert("bow", 30));
        SkyAlerts.scheduleFetch(c, false);
        WorkInfo first = pending();
        WorkManagerTestInitHelper.getTestDriver(c).setAllConstraintsMet(first.getId());
        WorkManagerTestInitHelper.getTestDriver(c).setInitialDelayMet(first.getId());
        for (int i = 0; i < 100 && pending().getId().equals(first.getId()); i++) Thread.sleep(50);
        assertFalse(first.getId().equals(pending().getId()));
        long delay = pending().getInitialDelayMillis();
        assertTrue("" + delay, delay > TimeUnit.MINUTES.toMillis(355) && delay <= TimeUnit.HOURS.toMillis(6));
    }

    private WorkInfo pending() throws Exception {
        WorkInfo found = null;
        for (WorkInfo w : WorkManager.getInstance(c).getWorkInfosForUniqueWork(SkyAlerts.WORK).get()) {
            if (!w.getState().isFinished()) found = w;
        }
        assertNotNull(found);
        return found;
    }
}
