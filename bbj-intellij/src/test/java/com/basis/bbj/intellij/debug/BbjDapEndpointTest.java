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
    void readsTheLanguageServerFormHostPortEnabled() throws IOException {
        properties("com.basis.debugServer.addr=127.0.0.1\\:4711\\:true\n");
        assertEquals(4711, BbjDapEndpoint.fromBbjHome(home).port());
        assertEquals("127.0.0.1:5000", BbjDapEndpoint.parse("localhost:5000:TRUE").toString());
        assertEquals("127.0.0.1:4711", BbjDapEndpoint.parse("::1:4711:true").toString());
        assertEquals("127.0.0.1:4711", BbjDapEndpoint.parse("[::1]:4711:true").toString());
    }

    @Test
    void enabledFalseSaysTheServerIsSwitchedOff() {
        IllegalArgumentException ex = assertThrows(IllegalArgumentException.class,
            () -> BbjDapEndpoint.parse("127.0.0.1:4711:false"));
        assertTrue(ex.getMessage().contains("switched off"), ex.getMessage());
        assertTrue(ex.getMessage().contains("127.0.0.1:4711:true"), ex.getMessage());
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
    void everyLoopbackHostConnectsTo127001LikeTheServerListens() {
        // BBjDapWrapper.startFromProperty listens on 127.0.0.1:<port> for any loopback host.
        assertEquals("127.0.0.1:4711", BbjDapEndpoint.parse("127.0.0.1:4711").toString());
        assertEquals("127.0.0.1:5000", BbjDapEndpoint.parse("localhost:5000").toString());
        assertEquals("127.0.0.1:4711", BbjDapEndpoint.parse("LocalHost:4711").toString());
        assertEquals("127.0.0.1:4711", BbjDapEndpoint.parse("127.1.2.3:4711").toString());
        assertEquals("127.0.0.1", BbjDapEndpoint.parse("[::1]:4711").host());
        assertEquals("127.0.0.1:4711", BbjDapEndpoint.parse("::1:4711").toString());
        assertEquals("127.0.0.1:4711", BbjDapEndpoint.parse("[0:0:0:0:0:0:0:1]:4711").toString());
    }

    @Test
    void aValueTheServerRejectsSaysItStartsNoServerAndShowsTheExpectedForm() {
        // The server needs a colon after a non-empty host: a bare port or ":port" starts nothing.
        for (String bad : new String[] {"4711", ":4711", "127.0.0.1:", "host:port", "127.0.0.1:true", "127.0.0.1:4711:maybe"}) {
            IllegalArgumentException ex = assertThrows(IllegalArgumentException.class,
                () -> BbjDapEndpoint.parse(bad), bad);
            assertTrue(ex.getMessage().contains(BbjDapEndpoint.ADDRESS_PROPERTY), ex.getMessage());
            assertTrue(ex.getMessage().contains("starts no DAP server"), ex.getMessage());
            assertTrue(ex.getMessage().contains("127.0.0.1:4711"), ex.getMessage());
        }
    }

    @Test
    void aPortOutOfRangeIsRejected() {
        for (String bad : new String[] {"127.0.0.1:0", "127.0.0.1:70000"}) {
            IllegalArgumentException ex = assertThrows(IllegalArgumentException.class,
                () -> BbjDapEndpoint.parse(bad), bad);
            assertTrue(ex.getMessage().contains("1 to 65535"), ex.getMessage());
        }
    }

    @Test
    void aHostThatIsNotLiterallyLoopbackIsRejectedWithoutALookup() {
        for (String bad : new String[] {"0.0.0.0:4711", "192.168.1.5:4711", "example.com:4711",
                "128.0.0.1:4711", "127.0.0.256:4711", "[fe80::1]:4711", "[::]:4711", "[127.0.0.1]:4711"}) {
            IllegalArgumentException ex = assertThrows(IllegalArgumentException.class,
                () -> BbjDapEndpoint.parse(bad), bad);
            assertTrue(ex.getMessage().contains("loopback"), ex.getMessage());
            assertTrue(ex.getMessage().contains("starts no DAP server"), ex.getMessage());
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
    void aMissingBbjdapFolderSaysTheServerIsNotInstalled() throws IOException {
        String message = BbjDapEndpoint.notInstalledMessage(home);
        assertEquals("The BBj DAP server is not installed: " + home.resolve(".lib").resolve("bbjds")
            + " is missing. Install BBj 27.00 or later with the installer feature BBj Language/Debug Servers (Development Environment) and restart BBjServices.", message);
        Files.createDirectories(home.resolve(".lib").resolve("bbjds"));
        assertNull(BbjDapEndpoint.notInstalledMessage(home));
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
