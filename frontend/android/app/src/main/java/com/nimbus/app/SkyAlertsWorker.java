package com.nimbus.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** The background fetch: at the time the server named, then again at the next one. */
public class SkyAlertsWorker extends Worker {

    public SkyAlertsWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        try {
            SkyAlerts.refresh(getApplicationContext());
        } catch (Exception e) {
            return Result.retry();
        }
        SkyAlerts.scheduleFetch(getApplicationContext(), true);
        return Result.success();
    }
}
