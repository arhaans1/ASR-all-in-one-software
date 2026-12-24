package com.asrmediapro.crm;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import android.util.Log;
import android.webkit.CookieManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;
import androidx.core.content.ContextCompat;
import com.getcapacitor.CapConfig;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.List;
import java.util.Map;

/** What a call shows in the phone's notifications, and the "declined" the server is told. */
final class CallNotifications {

    static final int INCOMING = 4101;
    static final int ONGOING = 4102;
    private static final String ONGOING_CHANNEL = "ongoing-call";

    private CallNotifications() {}

    /** Rings until it's answered, declined or over, and fills the screen of a locked phone. */
    static void showIncoming(Context context, Call call) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        PendingIntent screen = screen(context, call, IncomingCallActivity.SHOW, 1);
        NotificationCompat.Builder b = new NotificationCompat.Builder(context, "calls")
            .setSmallIcon(R.drawable.ic_stat_asr)
            .setColor(ContextCompat.getColor(context, R.color.notification))
            .setContentTitle(call.callerName)
            .setContentText(context.getString(R.string.call_incoming))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setTimeoutAfter(CallCenter.RING_MS)
            .setContentIntent(screen)
            .setFullScreenIntent(screen, true)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(person(call), hangUp(context, call), screen(context, call, IncomingCallActivity.ANSWER, 2)));
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            Uri ring = Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + context.getPackageName() + "/" + R.raw.ring);
            b.setSound(ring, AudioManager.STREAM_RING).setVibrate(new long[] { 0, 800, 200, 800, 1200 });
        }
        Notification n = b.build();
        n.flags |= Notification.FLAG_INSISTENT; // the ring goes on until the notification does
        try {
            manager.notify(INCOMING, n);
        } catch (RuntimeException e) {
            Log.w(CallCenter.TAG, "the call couldn't show", e);
        }
    }

    static void cancelIncoming(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancel(INCOMING);
    }

    /** While on the call: a tap opens the app, Hang up ends it. */
    static Notification ongoing(Context context, Call call) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(new NotificationChannel(ONGOING_CHANNEL, context.getString(R.string.channel_ongoing), NotificationManager.IMPORTANCE_LOW));
        }
        Intent open = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return new NotificationCompat.Builder(context, ONGOING_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_asr)
            .setColor(ContextCompat.getColor(context, R.color.notification))
            .setContentTitle(call.callerName)
            .setContentText(context.getString(R.string.call_ongoing))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setUsesChronometer(true)
            .setWhen(System.currentTimeMillis())
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(PendingIntent.getActivity(context, 3, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(person(call), hangUp(context, call)))
            .build();
    }

    /** A missed call, like the server's other notifications: a tap reaches the page through Capacitor's push plugin. */
    static void showMissed(Context context, Map<String, String> data) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        String tag = data.get("tag");
        Intent open = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("google.message_id", String.valueOf(tag))
            .putExtra("url", data.get("url"))
            .putExtra("kind", data.get("kind"));
        Notification n = new NotificationCompat.Builder(context, "messages")
            .setSmallIcon(R.drawable.ic_stat_asr)
            .setColor(ContextCompat.getColor(context, R.color.notification))
            .setContentTitle(data.get("title"))
            .setContentText(data.get("body"))
            .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, String.valueOf(tag).hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
            .build();
        try {
            manager.notify(tag, 0, n);
        } catch (RuntimeException e) {
            Log.w(CallCenter.TAG, "the missed call couldn't show", e);
        }
    }

    /** The app was opened: everything but a call is done with. */
    static void clearSeen(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        for (StatusBarNotification n : manager.getActiveNotifications()) {
            if (n.getId() != INCOMING && n.getId() != ONGOING) manager.cancel(n.getTag(), n.getId());
        }
    }

    /**
     * Declines a call that's still ringing (POST /api/comm-calls/<id>/decline), as the person signed in to the app: with
     * the web view's cookies, and what the server sets in return goes back there (it may have renewed the session).
     */
    static void decline(Context context, String callId, Runnable then) {
        Context app = context.getApplicationContext();
        new Thread(() -> {
            for (int i = 0; i < 3 && !post(app, callId); i++) {
                try {
                    Thread.sleep(700L * (i + 1));
                } catch (InterruptedException e) {
                    break;
                }
            }
            if (then != null) then.run();
        }, "asr-decline").start();
    }

    /** False when it's worth another try. */
    private static boolean post(Context context, String callId) {
        HttpURLConnection http = null;
        try {
            CapConfig config = CapConfig.loadDefault(context);
            URL url = new URL(new URL(config.getServerUrl()), "/api/comm-calls/" + callId + "/decline");
            String cookies = CookieManager.getInstance().getCookie(url.toString());
            if (cookies == null) return true; // signed out
            http = (HttpURLConnection) url.openConnection();
            http.setInstanceFollowRedirects(false);
            http.setConnectTimeout(3000);
            http.setReadTimeout(4000);
            http.setRequestMethod("POST");
            http.setRequestProperty("Cookie", cookies);
            http.setRequestProperty("User-Agent", "ASRCRMApp/android");
            http.setDoOutput(true);
            http.setFixedLengthStreamingMode(0);
            http.getOutputStream().close();
            int status = http.getResponseCode();
            for (Map.Entry<String, List<String>> h : http.getHeaderFields().entrySet()) {
                if (!"set-cookie".equalsIgnoreCase(h.getKey())) continue;
                for (String cookie : h.getValue()) CookieManager.getInstance().setCookie(url.toString(), cookie);
                CookieManager.getInstance().flush();
            }
            return status < 500;
        } catch (Exception e) {
            Log.w(CallCenter.TAG, "decline didn't reach the server", e);
            return false;
        } finally {
            if (http != null) http.disconnect();
        }
    }

    private static Person person(Call call) {
        return new Person.Builder().setName(call.callerName).setImportant(true).build();
    }

    private static PendingIntent screen(Context context, Call call, String action, int code) {
        Intent i = new Intent(context, IncomingCallActivity.class)
            .setAction(action)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION)
            .putExtras(call.toBundle());
        return PendingIntent.getActivity(context, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent hangUp(Context context, Call call) {
        Intent i = new Intent(context, CallActionReceiver.class).putExtras(call.toBundle());
        return PendingIntent.getBroadcast(context, 4, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
