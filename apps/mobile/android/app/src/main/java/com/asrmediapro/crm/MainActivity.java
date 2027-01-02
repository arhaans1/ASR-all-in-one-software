package com.asrmediapro.crm;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import androidx.annotation.RequiresApi;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** The extra by which Capacitor's push plugin knows a tapped notification. */
    private static final String TAP_ID = "google.message_id";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        makeChannels();
        registerPlugin(CallsPlugin.class);
        dropOldTap(getIntent());
        // The tapped notification that opened the app is in the intent: super hands it to Capacitor's push plugin, which
        // keeps it until the page listens (native-app-bridge.tsx). Taps while the app is open come through onNewIntent.
        super.onCreate(savedInstanceState);
    }

    /**
     * Android starts a closed app again from the recent apps with the intent that first opened it. If that was a tapped
     * notification, it was opened then: without this the old chat would open every time.
     */
    private void dropOldTap(Intent intent) {
        String id = intent == null ? null : intent.getStringExtra(TAP_ID);
        if (id == null) return;
        SharedPreferences saved = getPreferences(MODE_PRIVATE);
        if (id.equals(saved.getString(TAP_ID, null))) intent.removeExtra(TAP_ID);
        else saved.edit().putString(TAP_ID, id).apply();
    }

    @Override
    public void onResume() {
        super.onResume();
        // The app is open: the notifications that brought the person here (and the icon's dot) are done with, but not a call.
        CallNotifications.clearSeen(this);
    }

    /**
     * The notification channels the person sees in the phone's settings. The server names them by these ids
     * (ANDROID_CHANNELS in packages/core/src/push-native.ts). Android keeps a channel's sound and importance as they were
     * first made: to change one, give it a new id in both places.
     */
    private void makeChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;

        manager.createNotificationChannel(channel("messages", R.string.channel_messages, NotificationManager.IMPORTANCE_HIGH));
        manager.createNotificationChannel(channel("announcements", R.string.channel_announcements, NotificationManager.IMPORTANCE_HIGH));

        NotificationChannel calls = channel("calls", R.string.channel_calls, NotificationManager.IMPORTANCE_HIGH);
        Uri ring = Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + getPackageName() + "/" + R.raw.ring);
        calls.setSound(
            ring,
            new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
        );
        calls.enableVibration(true);
        calls.setVibrationPattern(new long[] { 0, 800, 200, 800, 1200, 800, 200, 800, 1200, 800, 200, 800 });
        manager.createNotificationChannel(calls);

        // A sale's short cash-register sound. It rings as loud as other notifications, not as a call.
        NotificationChannel sales = channel("sales", R.string.channel_sales, NotificationManager.IMPORTANCE_HIGH);
        sales.setSound(
            Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + getPackageName() + "/" + R.raw.sale),
            new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
        );
        manager.createNotificationChannel(sales);

        manager.createNotificationChannel(channel("quiet", R.string.channel_quiet, NotificationManager.IMPORTANCE_LOW));
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private NotificationChannel channel(String id, int name, int importance) {
        return new NotificationChannel(id, getString(name), importance);
    }
}
