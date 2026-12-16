package ar.illobre.controltv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.view.KeyEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * Muestra la página de /web dentro de un WebView y le da un "puente" de WebSocket nativo.
 *
 * Por qué: el TV LG rechaza ("invalid origin") cualquier WebSocket que venga de una página
 * web con origen http/https. Los WebSocket abiertos desde Java no mandan el encabezado
 * Origin, así que el TV los acepta.
 *
 * Contrato con app.js (clase NativeSocket):
 *   JS -> Java: AndroidWS.open(id, url), AndroidWS.send(id, texto), AndroidWS.close(id),
 *               AndroidWS.forgetPin(ip), AndroidWS.wake(macs, ip), AndroidWS.discover(ip)
 *   Java -> JS: window.__nativeWs._emit(id, tipo, datos, código)
 *               tipo = "open" | "message" | "close" ("close" se emite una sola vez;
 *               datos = "CERT_MISMATCH" si el certificado del TV no es el guardado)
 *               | "wake" (resultado de wake) | "discover" (TVs encontrados en la red)
 *
 * Solo se permiten wss:// a direcciones de la red local (ver TvTls).
 */
public class MainActivity extends Activity {

    private static final String APP_URL_PREFIX = "file:///android_asset/";

    private WebView web;
    private SharedPreferences pins;   // huella del certificado de cada TV (ver TvTls)
    private final Map<String, WebSocket> sockets = new ConcurrentHashMap<>();
    private OkHttpClient http;
    private final AtomicBoolean discovering = new AtomicBoolean(false);

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        pins = getSharedPreferences("tv_cert_pins", MODE_PRIVATE);
        http = TvTls.client(new TvTls.PinStore() {
            @Override public String get(String host) { return pins.getString(host, null); }
            // commit(): queda guardado antes de seguir con la conexión.
            @Override public void put(String host, String fp) { pins.edit().putString(host, fp).commit(); }
        });
        web = new WebView(this);
        web.setBackgroundColor(0xFF111318);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);   // localStorage: IP del TV y clave de emparejamiento
        // Solo hace falta file:///android_asset/, que funciona aunque esto esté apagado.
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // El puente AndroidWS solo debe estar al alcance de la página propia de la app:
        // cualquier intento de navegar a otra dirección se bloquea.
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.getUrl().toString().startsWith(APP_URL_PREFIX);
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidWS");
        setContentView(web);
        if (savedInstanceState == null) {
            web.loadUrl(APP_URL_PREFIX + "index.html");
        } else {
            web.restoreState(savedInstanceState);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    /**
     * Segundo plano (pantalla apagada, otra app): cero actividad. La página cierra sus
     * conexiones y timers; además se cortan los sockets desde acá por si la página no llega
     * a correr, y el WebView deja de dibujar y de ejecutar timers.
     */
    @Override
    protected void onPause() {
        web.evaluateJavascript("window.onAppPause && window.onAppPause()", null);
        for (WebSocket ws : sockets.values()) ws.cancel();
        web.onPause();
        web.pauseTimers();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.resumeTimers();
        web.onResume();
        web.evaluateJavascript("window.onAppResume && window.onAppResume()", null);
    }

    /** Los botones de volumen del celular controlan el volumen del TV. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN) {
            if (event.getAction() == KeyEvent.ACTION_DOWN) {
                String cmd = code == KeyEvent.KEYCODE_VOLUME_UP ? "volup" : "voldown";
                web.evaluateJavascript("window.onHardwareKey && window.onHardwareKey('" + cmd + "')", null);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    protected void onDestroy() {
        for (WebSocket ws : sockets.values()) ws.cancel();
        sockets.clear();
        web.destroy();
        super.onDestroy();
    }

    private void emit(String id, String type, String data, int code) {
        String js = "window.__nativeWs && window.__nativeWs._emit("
                + JSONObject.quote(id) + "," + JSONObject.quote(type) + ","
                + (data == null ? "null" : JSONObject.quote(data)) + "," + code + ")";
        web.post(() -> web.evaluateJavascript(js, null));
    }

    private class Bridge {
        @JavascriptInterface
        public void open(String id, String url) {
            // Solo conexiones cifradas a la red local: el TV escucha wss:// en el puerto 3001.
            HttpUrl parsed = HttpUrl.parse(url.replaceFirst("^wss://", "https://"));
            if (!url.startsWith("wss://") || parsed == null || !TvTls.isLocalNetwork(parsed.host())) {
                emit(id, "close", "Dirección no permitida", 1008);
                return;
            }
            Request req = new Request.Builder().url(url).build();
            WebSocket ws = http.newWebSocket(req, new WebSocketListener() {
                private boolean closed = false;

                private synchronized void finish(int code, String reason) {
                    if (closed) return;
                    closed = true;
                    sockets.remove(id);
                    emit(id, "close", reason, code);
                }

                @Override public void onOpen(WebSocket socket, Response response) {
                    // El certificado ya se comparó durante la negociación TLS (TvTls).
                    emit(id, "open", null, 0);
                }

                @Override public void onMessage(WebSocket socket, String text) {
                    emit(id, "message", text, 0);
                }

                @Override public void onClosing(WebSocket socket, int code, String reason) {
                    socket.close(1000, null);
                    finish(code, reason);
                }

                @Override public void onClosed(WebSocket socket, int code, String reason) {
                    finish(code, reason);
                }

                @Override public void onFailure(WebSocket socket, Throwable t, Response response) {
                    if (TvTls.isMismatch(t)) finish(1008, TvTls.MISMATCH);
                    else finish(1006, String.valueOf(t.getMessage()));
                }
            });
            sockets.put(id, ws);
        }

        @JavascriptInterface
        public void send(String id, String text) {
            WebSocket ws = sockets.get(id);
            if (ws != null) ws.send(text);
        }

        @JavascriptInterface
        public void close(String id) {
            WebSocket ws = sockets.get(id);
            if (ws != null && !ws.close(1000, null)) ws.cancel();
        }

        /** Olvida el certificado guardado de ese TV (al olvidar el emparejamiento o cambiar de TV). */
        @JavascriptInterface
        public void forgetPin(String host) {
            pins.edit().remove(host).apply();
        }

        /**
         * Busca TVs LG en la red (ver TvDiscovery). Responde con
         * _emit("disc", "discover", JSON, 0), donde JSON = [{"ip": "...", "same": true|false}].
         * "same" = el certificado es el mismo que el del TV guardado en knownIp; en ese caso la
         * huella se copia a la IP nueva, para que la conexión ahí quede protegida igual.
         */
        @JavascriptInterface
        public void discover(String knownIp) {
            if (!discovering.compareAndSet(false, true)) return;   // ya hay una búsqueda en curso
            new Thread(() -> {
                JSONArray result = new JSONArray();
                try {
                    String knownPin = knownIp == null ? null : pins.getString(knownIp, null);
                    for (String ip : TvDiscovery.findTvs(2500)) {
                        String fp = TvDiscovery.fingerprintOf(ip, 3000);
                        if (fp == null) continue;
                        boolean same = fp.equals(knownPin);
                        if (same && !ip.equals(knownIp)) pins.edit().putString(ip, fp).commit();
                        result.put(new JSONObject().put("ip", ip).put("same", same));
                    }
                } catch (Exception e) {
                    // Se devuelve lo encontrado hasta acá.
                } finally {
                    discovering.set(false);
                }
                emit("disc", "discover", result.toString(), 0);
            }).start();
        }

        /**
         * Prende el TV con Wake-on-LAN ("magic packet" por UDP broadcast).
         * macs: direcciones separadas por coma (cable y WiFi del TV); ip: la del TV,
         * para mandar también al broadcast de su subred.
         */
        @JavascriptInterface
        public void wake(String macs, String ip) {
            new Thread(() -> {
                try (DatagramSocket socket = new DatagramSocket()) {
                    socket.setBroadcast(true);
                    List<InetAddress> targets = new ArrayList<>();
                    targets.add(InetAddress.getByName("255.255.255.255"));
                    int lastDot = ip == null ? -1 : ip.lastIndexOf('.');
                    if (lastDot > 0) targets.add(InetAddress.getByName(ip.substring(0, lastDot) + ".255"));
                    for (int round = 0; round < 3; round++) {
                        for (String mac : macs.split(",")) {
                            byte[] packet = magicPacket(mac.trim());
                            if (packet == null) continue;
                            for (InetAddress addr : targets) {
                                for (int port : new int[]{9, 7}) {
                                    socket.send(new DatagramPacket(packet, packet.length, addr, port));
                                }
                            }
                        }
                        Thread.sleep(300);
                    }
                    emit("wol", "wake", "ok", 0);
                } catch (Exception e) {
                    emit("wol", "wake", "error: " + e.getMessage(), 0);
                }
            }).start();
        }
    }

    /** 6 bytes 0xFF + la MAC repetida 16 veces. */
    private static byte[] magicPacket(String mac) {
        String hex = mac.replaceAll("[^0-9A-Fa-f]", "");
        if (hex.length() != 12) return null;
        byte[] macBytes = new byte[6];
        for (int i = 0; i < 6; i++) {
            macBytes[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        byte[] packet = new byte[6 + 16 * 6];
        for (int i = 0; i < 6; i++) packet[i] = (byte) 0xFF;
        for (int i = 6; i < packet.length; i += 6) System.arraycopy(macBytes, 0, packet, i, 6);
        return packet;
    }
}
