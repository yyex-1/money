package com.yyex.jianji;

import com.getcapacitor.BridgeActivity;
import android.os.Bundle;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LedgerStoragePlugin.class);
        registerPlugin(LedgerFilesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
