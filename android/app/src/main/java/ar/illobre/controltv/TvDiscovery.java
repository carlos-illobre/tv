package ar.illobre.controltv;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Busca el TV en la red cuando no responde en la IP guardada (por ejemplo, porque el router
 * le dio otra después de un corte de luz o de internet).
 *
 * 1. SSDP: se pregunta por la red "¿hay algún TV LG?" y los TVs prendidos contestan con su IP.
 * 2. Para saber si es EL MISMO televisor (y no otro aparato que dice ser un TV), se lee el
 *    certificado del puerto 3001 y se compara su huella con la guardada (ver TvTls). La
 *    huella no se puede falsificar sin la clave privada del TV.
 *
 * Es Java puro (sin clases de Android) para poder probarlo en una JVM.
 */
final class TvDiscovery {

    private static final String SEARCH_TARGET = "urn:lge-com:service:webos-second-screen:1";
    private static final String M_SEARCH =
            "M-SEARCH * HTTP/1.1\r\n"
            + "HOST: 239.255.255.250:1900\r\n"
            + "MAN: \"ssdp:discover\"\r\n"
            + "MX: 2\r\n"
            + "ST: " + SEARCH_TARGET + "\r\n\r\n";

    private TvDiscovery() {}

    /** IPs de los TVs LG que contestan en la red local (puede estar vacía). */
    static List<String> findTvs(int waitMs) {
        Set<String> found = new LinkedHashSet<>();
        try (DatagramSocket socket = new DatagramSocket()) {
            byte[] msg = M_SEARCH.getBytes(StandardCharsets.US_ASCII);
            InetAddress group = InetAddress.getByName("239.255.255.250");
            // UDP puede perderse: se pregunta dos veces.
            for (int i = 0; i < 2; i++) socket.send(new DatagramPacket(msg, msg.length, group, 1900));
            long end = System.currentTimeMillis() + waitMs;
            byte[] buf = new byte[2048];
            while (true) {
                long left = end - System.currentTimeMillis();
                if (left <= 0) break;
                socket.setSoTimeout((int) left);
                DatagramPacket reply = new DatagramPacket(buf, buf.length);
                try {
                    socket.receive(reply);
                } catch (SocketTimeoutException e) {
                    break;
                }
                String text = new String(reply.getData(), 0, reply.getLength(), StandardCharsets.US_ASCII);
                String ip = reply.getAddress().getHostAddress();
                if (text.toLowerCase(Locale.ROOT).contains(SEARCH_TARGET) && TvTls.isLocalNetwork(ip)) {
                    found.add(ip);
                }
            }
        } catch (Exception e) {
            // Sin red: no se encontró nada.
        }
        return new ArrayList<>(found);
    }

    /** Huella SHA-256 del certificado que presenta el TV en ip:3001, o null si no contesta. */
    static String fingerprintOf(String ip, int timeoutMs) {
        if (!TvTls.isLocalNetwork(ip)) return null;
        final X509Certificate[][] seen = new X509Certificate[1][];
        // Solo para LEER el certificado: esta conexión no manda ni recibe datos.
        TrustManager capture = new X509TrustManager() {
            @Override public void checkClientTrusted(X509Certificate[] chain, String authType) {}
            @Override public void checkServerTrusted(X509Certificate[] chain, String authType) { seen[0] = chain; }
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        };
        try {
            SSLContext ssl = SSLContext.getInstance("TLS");
            ssl.init(null, new TrustManager[]{capture}, null);
            try (SSLSocket socket = (SSLSocket) ssl.getSocketFactory().createSocket()) {
                socket.connect(new InetSocketAddress(ip, 3001), timeoutMs);
                socket.setSoTimeout(timeoutMs);
                socket.startHandshake();
            }
            return seen[0] == null || seen[0].length == 0 ? null : TvTls.fingerprint(seen[0][0]);
        } catch (Exception e) {
            return null;
        }
    }
}
