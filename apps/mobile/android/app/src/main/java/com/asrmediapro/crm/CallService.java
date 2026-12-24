package com.asrmediapro.crm;

import android.Manifest;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/** Keeps the app and its microphone going while the person is on a call and looks at something else. */
public class CallService extends Service {

    /** Android stops an app whose service is stopped before it came to the foreground: then it stops itself (below). */
    private static boolean up;

    static void start(Context context, Call call) {
        try {
            ContextCompat.startForegroundService(context, new Intent(context, CallService.class).putExtras(call.toBundle()));
        } catch (RuntimeException e) {
            Log.w(CallCenter.TAG, "the call runs without its service", e);
        }
    }

    static void stop(Context context) {
        if (up) context.stopService(new Intent(context, CallService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Call call = intent == null ? null : Call.from(intent.getExtras());
        if (call == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        int types = 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            types = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL;
            // Refused until the person allows the microphone; the page's "connected" asks again.
            if (CallCenter.may(this, Manifest.permission.RECORD_AUDIO)) types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            types = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL;
        }
        if (!foreground(call, types) && types != 0) foreground(call, Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL : 0);
        // The call ended while this was starting.
        if (!CallCenter.get(this).is(call.id)) stopSelf();
        return START_NOT_STICKY;
    }

    private boolean foreground(Call call, int types) {
        try {
            ServiceCompat.startForeground(this, CallNotifications.ONGOING, CallNotifications.ongoing(this, call), types);
            up = true;
            return true;
        } catch (RuntimeException e) {
            Log.w(CallCenter.TAG, "no foreground service for the call", e);
            return false;
        }
    }

    @Override
    public void onDestroy() {
        up = false;
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
