package com.asrmediapro.crm;

import android.app.NotificationManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The page's side of a call (apps/web/src/lib/native-calls.ts). The iPhone app has the same plugin: keep them in step. */
@CapacitorPlugin(name = "AsrCalls")
public class CallsPlugin extends Plugin {

    /** NATIVE_CALLS_VERSION in packages/core/src/push-native.ts: from 1, calls come as data messages and ring here. */
    private static final int VERSION = 1;

    @Override
    public void load() {
        CallCenter.onMain(() -> CallCenter.get(getContext()).attach(this));
    }

    @Override
    protected void handleOnDestroy() {
        CallCenter.get(getContext()).detach(this);
    }

    /** Kept for the page that's still loading. */
    void send(String event, JSObject data) {
        notifyListeners(event, data, true);
    }

    @PluginMethod
    public void info(PluginCall call) {
        CallCenter.onMain(() -> {
            JSObject r = new JSObject();
            r.put("version", VERSION);
            Call now = CallCenter.get(getContext()).current();
            r.put("callId", now == null ? null : now.id);
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            r.put("fullScreen", Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE || manager == null || manager.canUseFullScreenIntent());
            call.resolve(r);
        });
    }

    @PluginMethod
    public void update(PluginCall call) {
        String id = call.getString("callId");
        String state = call.getString("state");
        if (id == null || state == null) {
            call.reject("callId and state are needed");
            return;
        }
        CallCenter.onMain(() -> {
            CallCenter.get(getContext()).update(id, state);
            call.resolve();
        });
    }

    @PluginMethod
    public void idle(PluginCall call) {
        CallCenter.onMain(() -> {
            CallCenter.get(getContext()).idle();
            call.resolve();
        });
    }

    /** The page's microphone is the only one there is: nothing to do here. */
    @PluginMethod
    public void setMuted(PluginCall call) {
        call.resolve();
    }

    @PluginMethod
    public void setSpeaker(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        CallCenter.onMain(() -> {
            CallCenter.get(getContext()).setSpeaker(on);
            call.resolve();
        });
    }

    /** Android 14 and later: where the person lets the app's calls fill the lock screen. */
    @PluginMethod
    public void openFullScreenSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            Uri app = Uri.parse("package:" + getContext().getPackageName());
            getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, app));
        }
        call.resolve();
    }
}
