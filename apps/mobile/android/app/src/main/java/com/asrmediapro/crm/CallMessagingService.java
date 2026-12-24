package com.asrmediapro.crm;

import androidx.annotation.NonNull;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/**
 * Every push for the app. Calls (data-only messages, so this runs even when the app was closed) ring here; everything
 * else goes on to Capacitor's plugin, as do new tokens. Android allows one such service: the manifest takes the
 * plugin's own out.
 */
public class CallMessagingService extends MessagingService {

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        Map<String, String> data = message.getData();
        Call call = message.getNotification() == null ? Call.parse(data.get("call")) : null;
        if (call == null) {
            super.onMessageReceived(message);
            return;
        }
        String kind = data.get("kind");
        CallCenter.onMain(() -> {
            CallCenter center = CallCenter.get(this);
            if ("call".equals(kind)) center.ring(call);
            else center.stopped(call);
            if ("missed-call".equals(kind)) CallNotifications.showMissed(getApplicationContext(), data);
        });
    }
}
