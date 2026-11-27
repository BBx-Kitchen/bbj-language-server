package com.basis.bbj.intellij.debug;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class BbjDapEndpointTest {

    @TempDir
    Path home;

    private void properties(String text) throws IOException {
        Files.createDirectories(home.resolve("cfg"));
        Files.writeString(home.resolve("cfg/BBj.properties"), text);
    }

    @Test
    void readsTheAddressAsBbjServicesWritesIt() throws IOException {
        // BBjServices escapes the colon in BBj.properties; Properties.load undoes it.
        properties("com.basis.other=1\ncom.basis.debugServer.addr=127.0.0.1\\:4711\n");
        BbjDapEndpoint e = BbjDapEndpoint.fromBbjHome(home);
        assertEquals("127.0.0.1", e.host());
        assertEquals(4711, e.port());
    }

    @Test
    void noPropertyMeansNoDapServer() throws IOException {
        properties("com.basis.other=1\n");
        assertNull(BbjDapEndpoint.fromBbjHome(home));
        properties("com.basis.debugServer.addr=  \n");
        assertNull(BbjDapEndpoint.fromBbjHome(home));
    }

    @Test
    void missingBbjPropertiesIsAnIoError() {
        assertThrows(IOException.class, () -> BbjDapEndpoint.fromBbjHome(home));
    }

    @Test
    void parsesTheAddressForms() {
        assertEquals("127.0.0.1:4711", BbjDapEndpoint.parse("4711").toString());
        assertEquals("127.0.0.1:4711", BbjDapEndpoint.parse(":4711").toString());
        assertEquals("localhost:5000", BbjDapEndpoint.parse("localhost:5000").toString());
        assertEquals("::1", BbjDapEndpoint.parse("[::1]:4711").host());
    }

    @Test
    void rejectsABadAddressWithTheKeyInTheMessage() {
        for (String bad : new String[] {"127.0.0.1:", "host:port", "127.0.0.1:0", "127.0.0.1:70000"}) {
            IllegalArgumentException ex = assertThrows(IllegalArgumentException.class,
                () -> BbjDapEndpoint.parse(bad), bad);
            assertTrue(ex.getMessage().contains(BbjDapEndpoint.ADDRESS_PROPERTY), ex.getMessage());
        }
    }

    @Test
    void readsAndTrimsTheSecret() throws IOException {
        Files.createDirectories(home.resolve("cfg"));
        Files.writeString(home.resolve("cfg/dap-server.secret"), "abc-123\n");
        assertEquals("abc-123", BbjDapEndpoint.readSecret(home));
    }

    @Test
    void aMissingOrEmptySecretIsAnError() throws IOException {
        assertThrows(NoSuchFileException.class, () -> BbjDapEndpoint.readSecret(home));
        Files.createDirectories(home.resolve("cfg"));
        Files.writeString(home.resolve("cfg/dap-server.secret"), "  \n");
        assertThrows(IOException.class, () -> BbjDapEndpoint.readSecret(home));
    }

    @Test
    void reachableOnlyWhileSomethingListens() throws IOException {
        int port;
        try (ServerSocket server = new ServerSocket(0)) {
            port = server.getLocalPort();
            assertTrue(BbjDapEndpoint.parse("127.0.0.1:" + port).isReachable(1000));
        }
        assertFalse(BbjDapEndpoint.parse("127.0.0.1:" + port).isReachable(1000));
    }
}
