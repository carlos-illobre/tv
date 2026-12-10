package ar.illobre.controltv;

import java.net.InetAddress;
import java.net.Socket;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509ExtendedTrustManager;

import okhttp3.OkHttpClient;

/**
 * Conexión cifrada con el TV (wss://IP:3001).
 *
 * El TV usa un certificado autofirmado por LG, que ninguna autoridad respalda y que no
 * está a nombre de su IP. Por eso la validez se decide con "confianza en el primer uso":
 * la primera conexión guarda la huella SHA-256 del certificado y las siguientes exigen
 * la misma. La comparación se hace durante la negociación TLS (cuando el certificado está
 * disponible): si no coincide, la conexión no llega a establecerse y la página nunca manda
 * la clave de emparejamiento.
 *
 * Ojo: no usar response.handshake().peerCertificates() para esto. Con un TrustManager propio
 * OkHttp intenta "limpiar" la cadena contra autoridades conocidas, falla y devuelve una lista
 * vacía (versión 1.2.0, que bloqueaba siempre).
 *
 * Solo se aceptan direcciones de la red local (192.168.x.x, 10.x.x.x, 172.16-31.x.x).
 * Es Java puro (sin clases de Android) para poder probarlo en una JVM.
 */
final class TvTls {

    static final String MISMATCH = "CERT_MISMATCH";

    /** Dónde se guardan las huellas (en la app: SharedPreferences). */
    interface PinStore {
        String get(String host);
        void put(String host, String fingerprint);
    }

    private TvTls() {}

    static OkHttpClient client(PinStore pins) {
        try {
            X509ExtendedTrustManager trust = new PinningTrustManager(pins);
            SSLContext ssl = SSLContext.getInstance("TLS");
            ssl.init(null, new TrustManager[]{trust}, null);
            return new OkHttpClient.Builder()
                    .sslSocketFactory(ssl.getSocketFactory(), trust)
                    // El certificado no está a nombre de la IP; la identidad la da la huella.
                    .hostnameVerifier((hostname, session) -> isLocalNetwork(hostname))
                    .connectTimeout(5, TimeUnit.SECONDS)
                    // Detecta el TV apagado con el control (sin pong = conexión caída). Solo corre
                    // con la app en primer plano: en segundo plano no hay conexiones abiertas.
                    .pingInterval(10, TimeUnit.SECONDS)
                    .build();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    static boolean isLocalNetwork(String host) {
        try {
            // host es una IP literal (la del TV), así que esto no consulta DNS.
            return host != null && host.matches("[0-9.]+") && InetAddress.getByName(host).isSiteLocalAddress();
        } catch (Exception e) {
            return false;
        }
    }

    /** true si la falla de conexión fue porque el certificado no es el guardado. */
    static boolean isMismatch(Throwable t) {
        for (Throwable c = t; c != null; c = c.getCause()) {
            if (c.getMessage() != null && c.getMessage().contains(MISMATCH)) return true;
        }
        return false;
    }

    static String fingerprint(X509Certificate cert) throws CertificateException {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
            StringBuilder sb = new StringBuilder();
            for (byte b : digest) sb.append(String.format("%02X", b));
            return sb.toString();
        } catch (Exception e) {
            throw new CertificateException("No pude leer el certificado del TV", e);
        }
    }

    private static final class PinningTrustManager extends X509ExtendedTrustManager {
        private final PinStore pins;

        PinningTrustManager(PinStore pins) { this.pins = pins; }

        private void check(X509Certificate[] chain, String host) throws CertificateException {
            if (chain == null || chain.length == 0) throw new CertificateException("El TV no mandó certificado");
            if (!isLocalNetwork(host)) throw new CertificateException("Dirección fuera de la red local");
            String fp = fingerprint(chain[0]);
            synchronized (pins) {
                String saved = pins.get(host);
                if (saved == null) {
                    pins.put(host, fp);   // primera vez: se confía y se recuerda
                } else if (!saved.equals(fp)) {
                    throw new CertificateException(MISMATCH);
                }
            }
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType, Socket socket) throws CertificateException {
            check(chain, socket.getInetAddress().getHostAddress());
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType, SSLEngine engine) throws CertificateException {
            check(chain, engine.getPeerHost());
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            // Sin saber a qué IP se conectó no se puede comparar la huella: no confiar.
            throw new CertificateException("No se puede verificar el TV sin su dirección");
        }

        @Override
        public void checkClientTrusted(X509Certificate[] chain, String authType, Socket socket) throws CertificateException {
            throw new CertificateException("No se usan certificados de cliente");
        }

        @Override
        public void checkClientTrusted(X509Certificate[] chain, String authType, SSLEngine engine) throws CertificateException {
            throw new CertificateException("No se usan certificados de cliente");
        }

        @Override
        public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            throw new CertificateException("No se usan certificados de cliente");
        }

        @Override
        public X509Certificate[] getAcceptedIssuers() {
            return new X509Certificate[0];
        }
    }
}
