package com.dokxo.voztv;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class ArranqueReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        c.startService(new Intent(c, VozService.class));
    }
}
