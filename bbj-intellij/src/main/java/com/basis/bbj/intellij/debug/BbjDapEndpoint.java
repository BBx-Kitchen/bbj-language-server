package com.basis.bbj.intellij.debug;

import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.Properties;

/**
 * Where the BBj DAP server listens and how a launch proves it may use it.
 * <p>
 * BBjServices starts its DAP server only when {@code com.basis.debugServer.addr} is set in
 * {@code <BBj home>/cfg/BBj.properties} (for example {@code 127.0.0.1:4711}). At each start it
 * writes a fresh secret to {@code <BBj home>/cfg/dap-server.secret}, readable only by the
 * BBjServices account; a {@code launch} without that secret is refused. Everything here is plain
 * Java with no IntelliJ dependency, so it is unit-tested directly.
 */
public final class BbjDapEndpoint {

    /** The BBj.properties key that switches the DAP server on and names its address. */
    public static final String ADDRESS_PROPERTY = "com.basis.debugServer.addr";
    /** The secret file BBjServices writes at each start, in {@code <BBj home>/cfg}. */
    public static final String SECRET_FILE = "dap-server.secret";

    public static final String DEFAULT_HOST = "127.0.0.1";
    public static final int DEFAULT_PORT = 4711;

    private final String m_host;
    private final int m_port;

    BbjDapEndpoint(@NotNull String host, int port) {
        m_host = host;
        m_port = port;
    }

    public @NotNull String host() {
        return m_host;
    }

    public int port() {
        return m_port;
    }

    /**
     * Reads the DAP address from {@code <bbjHome>/cfg/BBj.properties}. Returns {@code null} when the
     * file has no {@link #ADDRESS_PROPERTY}, which means BBjServices starts no DAP server.
     *
     * @throws IOException when BBj.properties cannot be read
     * @throws IllegalArgumentException when the property is not {@code host:port}
     */
    public static @Nullable BbjDapEndpoint fromBbjHome(@NotNull Path bbjHome) throws IOException {
        Properties props = new Properties();
        try (InputStream in = Files.newInputStream(bbjHome.resolve("cfg").resolve("BBj.properties"))) {
            props.load(in);
        }
        String value = props.getProperty(ADDRESS_PROPERTY);
        return value == null || value.isBlank() ? null : parse(value.trim());
    }

    /**
     * Parses {@code host:port}, {@code :port} or a bare {@code port}; a missing host means
     * {@link #DEFAULT_HOST}. IPv6 hosts are written in brackets: {@code [::1]:4711}.
     */
    static @NotNull BbjDapEndpoint parse(@NotNull String value) {
        String host = DEFAULT_HOST;
        String port = value;
        int colon = value.lastIndexOf(':');
        if (colon >= 0) {
            port = value.substring(colon + 1);
            String h = value.substring(0, colon).trim();
            if (h.startsWith("[") && h.endsWith("]")) {
                h = h.substring(1, h.length() - 1);
            }
            if (!h.isEmpty()) {
                host = h;
            }
        }
        try {
            int p = Integer.parseInt(port.trim());
            if (p < 1 || p > 65535) {
                throw new NumberFormatException();
            }
            return new BbjDapEndpoint(host, p);
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException(ADDRESS_PROPERTY + " is \"" + value
                + "\", expected host:port such as 127.0.0.1:4711");
        }
    }

    /**
     * Reads the secret of the running BBjServices. The caller turns the exceptions into a message
     * for the user; the secret itself is never logged or shown.
     *
     * @throws NoSuchFileException when BBjServices has not written it (DAP server off, or another BBj home)
     * @throws IOException when it cannot be read (typically: BBjServices runs as another user)
     */
    public static @NotNull String readSecret(@NotNull Path bbjHome) throws IOException {
        String secret = Files.readString(secretFile(bbjHome), StandardCharsets.UTF_8).trim();
        if (secret.isEmpty()) {
            throw new IOException(secretFile(bbjHome) + " is empty");
        }
        return secret;
    }

    public static @NotNull Path secretFile(@NotNull Path bbjHome) {
        return bbjHome.resolve("cfg").resolve(SECRET_FILE);
    }

    /**
     * One connect attempt, closed at once. LSP4IJ itself retries without a pause and without a
     * message while nothing listens, so the descriptor checks first and reports a clear error.
     */
    public boolean isReachable(int timeoutMillis) {
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress(m_host, m_port), timeoutMillis);
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    @Override
    public String toString() {
        return m_host + ":" + m_port;
    }
}
