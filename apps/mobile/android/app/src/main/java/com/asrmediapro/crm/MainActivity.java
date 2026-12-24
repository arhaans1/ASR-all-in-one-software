package com.asrmediapro.crm;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ContentResolver;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import androidx.annotation.RequiresApi;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        makeChannels();
        registerPlugin(CallsPlugin.class);
        super.onCreate(savedInstanceState);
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

        manager.createNotificationChannel(channel("quiet", R.string.channel_quiet, NotificationManager.IMPORTANCE_LOW));
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private NotificationChannel channel(String id, int name, int importance) {
        return new NotificationChannel(id, getString(name), importance);
    }
}
