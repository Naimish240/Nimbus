package com.nimbus.app;

import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

/** The widget's cards for Android 11 and older, which cannot take them with the widget itself. */
public class HorizonCards extends RemoteViewsService {

    static final String EXTRA_SIZE = "size";

    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new Factory(getApplicationContext(), intent.getIntArrayExtra(EXTRA_SIZE));
    }

    static final class Factory implements RemoteViewsFactory {

        private final Context c;
        private final int[] size;
        private List<JSONObject> events = new ArrayList<>();

        Factory(Context c, int[] size) {
            this.c = c;
            this.size = size;
        }

        @Override public void onCreate() {}
        @Override public void onDestroy() {}
        @Override public void onDataSetChanged() { events = HorizonWidget.coming(c); }
        @Override public int getCount() { return events.size(); }
        @Override public RemoteViews getViewAt(int i) { return i < events.size() ? HorizonWidget.card(c, events, i, size) : null; }
        @Override public RemoteViews getLoadingView() { return null; }
        @Override public int getViewTypeCount() { return 1; }
        @Override public long getItemId(int i) { return i; }
        @Override public boolean hasStableIds() { return true; }
    }
}
