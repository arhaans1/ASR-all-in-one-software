package com.asrmediapro.crm;

import android.net.Uri;
import android.os.Build;
import android.telecom.Connection;
import android.telecom.ConnectionRequest;
import android.telecom.ConnectionService;
import android.telecom.DisconnectCause;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import androidx.annotation.RequiresApi;

/** Android's Telecom asks this for the call CallCenter told it about. */
@RequiresApi(Build.VERSION_CODES.O)
public class CallConnectionService extends ConnectionService {

    @Override
    public Connection onCreateIncomingConnection(PhoneAccountHandle account, ConnectionRequest request) {
        Uri address = request.getAddress();
        CallCenter center = CallCenter.get(this);
        CallConnection connection = new CallConnection(getApplicationContext(), address == null ? "" : address.getSchemeSpecificPart());
        Call call = center.current();
        connection.setAddress(address, TelecomManager.PRESENTATION_ALLOWED);
        if (call != null) connection.setCallerDisplayName(call.callerName, TelecomManager.PRESENTATION_ALLOWED);
        connection.setRinging();
        // Last: it may have been answered already.
        if (!center.connected(connection)) return Connection.createFailedConnection(new DisconnectCause(DisconnectCause.CANCELED));
        return connection;
    }

    @Override
    public void onCreateIncomingConnectionFailed(PhoneAccountHandle account, ConnectionRequest request) {
        // Another app's call is on, for example. It still shows; the person decides.
        Uri address = request == null ? null : request.getAddress();
        if (address != null) CallCenter.get(this).show(address.getSchemeSpecificPart());
    }
}
