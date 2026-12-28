package com.yyex.jianji;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;
import org.json.JSONObject;
import java.util.Iterator;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Small synchronous JSON store matching the existing wx storage contract. */
@CapacitorPlugin(name = "LedgerStorage")
public class LedgerStoragePlugin extends Plugin {
    @Override
    public void load() {
        SharedPreferences preferences = getContext().getSharedPreferences("jianji_ledger", Context.MODE_PRIVATE);
        // Plugin load runs before Bridge.loadWebView. Only our bundled local
        // pages are loaded; arbitrary paths and arbitrary keys are not exposed.
        getBridge().getWebView().addJavascriptInterface(new StorageBridge(preferences), "LedgerNativeStorage");
    }

    public static final class StorageBridge {
        private final SharedPreferences preferences;
        StorageBridge(SharedPreferences preferences) { this.preferences = preferences; }
        private void requireLedgerKey(String key) {
            if (key == null || !key.startsWith("ledger:") || key.length() > 150) {
                throw new IllegalArgumentException("Invalid ledger key");
            }
        }
        @JavascriptInterface
        public String getItem(String key) {
            requireLedgerKey(key);
            // Return explicit JSON null rather than Java null across WebView's
            // JavaScript interface, whose null conversion can differ by engine.
            return preferences.getString(key, "null");
        }
        @JavascriptInterface
        public boolean setItem(String key, String value) {
            requireLedgerKey(key);
            // commit waits for disk persistence; success must survive an
            // immediate Android force-stop, unlike a WebView's delayed flush.
            return preferences.edit().putString(key, value).commit();
        }
        @JavascriptInterface
        public boolean removeItem(String key) {
            requireLedgerKey(key);
            return preferences.edit().remove(key).commit();
        }
        @JavascriptInterface
        public boolean applyBatch(String json) {
            try {
                JSONObject values = new JSONObject(json);
                if (values.length() > 9) throw new IllegalArgumentException("Too many keys");
                SharedPreferences.Editor editor = preferences.edit();
                Iterator<String> keys = values.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    requireLedgerKey(key);
                    if (values.isNull(key)) editor.remove(key);
                    else editor.putString(key, values.getString(key));
                }
                return editor.commit();
            } catch (Exception error) { throw new IllegalArgumentException("Invalid backup batch",error); }
        }
    }
}
