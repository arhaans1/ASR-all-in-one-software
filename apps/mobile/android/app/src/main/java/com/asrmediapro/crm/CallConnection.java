package com.asrmediapro.crm;

import android.content.Context;
import android.os.Build;
import android.telecom.CallAudioState;
import android.telecom.Connection;
import androidx.annotation.RequiresApi;

/** The call as Android's Telecom sees it: what a headset, a car or a watch does with it comes in here. */
@RequiresApi(Build.VERSION_CODES.O)
final class CallConnection extends Connection {

    final String callId;
    private final Context context;

    CallConnection(Context context, String callId) {
        this.context = context;
        this.callId = callId;
        setConnectionProperties(PROPERTY_SELF_MANAGED);
        setAudioModeIsVoip(true);
    }

    @Override
    public void onShowIncomingCallUi() {
        CallCenter.get(context).show(callId);
    }

    @Override
    public void onAnswer() {
        CallCenter.get(context).answer(callId, true);
    }

    @Override
    public void onReject() {
        CallCenter.get(context).hangUp(callId, null);
    }

    @Override
    public void onDisconnect() {
        CallCenter.get(context).hangUp(callId, null);
    }

    @Override
    public void onAbort() {
        CallCenter.get(context).hangUp(callId, null);
    }

    @Override
    public void onCallAudioStateChanged(CallAudioState state) {
        // The page switches its own microphone off and on.
    }
}
