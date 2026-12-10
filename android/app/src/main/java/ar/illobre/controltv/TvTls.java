package ar.illobre.controltv;

import android.content.SharedPreferences;

import java.net.InetAddress;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.List;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.Handshake;
import okhttp3.OkHttpClient;

/**
 * Conexión cifrada con el TV (wss://IP:3001).
 *
 * El TV usa un certificado autofirmado por LG, que ninguna autoridad respalda y que no
 * está a nombre de su IP. Por eso la validez se decide con "confianza en el primer uso":
 * la primera conexión guarda la huella SHA-256 del certificado y las siguientes exigen
 * la misma. Si cambia (otro aparato haciéndose pasar por el TV), la conexión se corta
 * antes de que la página mande la clave de emparejamiento.
 *
 * Solo se aceptan direcciones de la red local (192.168.x.x, 10.x.x.x, 172.16-31.x.x).
 */
final class TvTls {

    static final String MISMATCH = "CERT_MISMATCH";

    private TvTls() {}

    static OkHttpClient client() {
        try {
            X509TrustManager pinnedAfterHandshake = new X509TrustManager() {
                @Override
                public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                    // La huella se compara en checkPin(), cuando ya se sabe a qué IP se conectó.
                    if (chain == null || chain.length == 0) throw new CertificateException("El TV no mandó certificado");
                }

                @Override
                public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                    throw new CertificateException("No se usan certificados de cliente");
                }

                @Override
                public X509Certificate[] getAcceptedIssuers() {
                    return new X509Certificate[0];
                }
            };
            SSLContext ssl = SSLContext.getInstance("TLS");
            ssl.init(null, new TrustManager[]{pinnedAfterHandshake}, null);
            return new OkHttpClient.Builder()
                    .sslSocketFactory(ssl.getSocketFactory(), pinnedAfterHandshake)
                    .hostnameVerifier((hostname, session) -> isLocalNetwork(hostname))
                    .connectTimeout(5, TimeUnit.SECONDS)
                    .pingInterval(20, TimeUnit.SECONDS)
                    .build();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    static boolean isLocalNetwork(String host) {
        try {
            // host es una IP literal (la del TV), así que esto no consulta DNS.
            return host.matches("[0-9.]+") && InetAddress.getByName(host).isSiteLocalAddress();
        } catch (Exception e) {
            return false;
        }
    }

    /** true si el certificado es el guardado para ese TV (o si es la primera vez, y entonces lo guarda). */
    static synchronized boolean checkPin(SharedPreferences pins, String host, Handshake handshake) {
        if (handshake == null) return false;
        List<Certificate> certs = handshake.peerCertificates();
        if (certs.isEmpty()) return false;
        String fingerprint;
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(certs.get(0).getEncoded());
            StringBuilder sb = new StringBuilder();
            for (byte b : digest) sb.append(String.format("%02X", b));
            fingerprint = sb.toString();
        } catch (Exception e) {
            return false;
        }
        String saved = pins.getString(host, null);
        if (saved == null) {
            pins.edit().putString(host, fingerprint).apply();
            return true;
        }
        return saved.equals(fingerprint);
    }
}
