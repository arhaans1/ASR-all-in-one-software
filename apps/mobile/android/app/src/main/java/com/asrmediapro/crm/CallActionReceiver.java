package com.asrmediapro.crm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Decline, or Hang up, on a call's notification. */
public class CallActionReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        Call call = Call.from(intent.getExtras());
        if (call == null) return;
        PendingResult result = goAsync(); // until the server knows
        CallCenter.get(context).hangUp(call.id, result::finish);
    }
}
