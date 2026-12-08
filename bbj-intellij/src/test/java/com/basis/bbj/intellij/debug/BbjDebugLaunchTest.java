package com.basis.bbj.intellij.debug;

import com.basis.bbj.intellij.debug.BbjDebugLaunch.Client;
import com.basis.bbj.intellij.debug.BbjDebugLaunch.Console;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class BbjDebugLaunchTest {

    @Test
    void consoleProgramCarriesEveryFieldWithTheTypeTheServerChecks() {
        Map<String, Object> p = new BbjDebugLaunch("/p/orders.bbj", List.of("a", "3"), "/p", "/p/config.bbx",
            true, Console.IO, Client.BBJ).toDapParameters("s3cret");
        assertEquals("launch", p.get("request"));
        assertEquals("/p/orders.bbj", p.get("program"));
        assertEquals(List.of("a", "3"), p.get("args"));   // strings, never numbers
        assertEquals("/p", p.get("cwd"));
        assertEquals("/p/config.bbx", p.get("config"));
        assertEquals(Boolean.TRUE, p.get("stopOnEntry"));
        assertEquals("io", p.get("console"));
        assertEquals("s3cret", p.get("secret"));
        assertFalse(p.containsKey("client"));
        assertFalse(p.containsKey("debugToken"));
    }

    @Test
    void classpathAsRunPassesItAndNoneForBlankOrTheEmSentinelOrWeb() {
        assertEquals("addon", new BbjDebugLaunch("/p/a.bbj", List.of(), null, null, "addon",
            false, Console.WINDOW, Client.BBJ).toDapParameters("s").get("classpath"));
        for (String none : new String[] {null, "", "  ", "--"}) {
            assertFalse(new BbjDebugLaunch("/p/a.bbj", List.of(), null, null, none,
                false, Console.WINDOW, Client.BBJ).toDapParameters("s").containsKey("classpath"), String.valueOf(none));
        }
        assertFalse(new BbjDebugLaunch("/p/a.bbj", List.of(), null, null, "addon",
            false, Console.WINDOW, Client.DWC).toDapParameters("s").containsKey("classpath"));
    }

    @Test
    void emptyFieldsAreLeftOutSoTheServerDefaultsApply() {
        Map<String, Object> p = new BbjDebugLaunch("/p/orders.bbj", List.of(), " ", null,
            false, Console.WINDOW, Client.BBJ).toDapParameters("s");
        assertFalse(p.containsKey("args"));
        assertFalse(p.containsKey("cwd"));
        assertFalse(p.containsKey("config"));
        assertEquals("window", p.get("console"));
        assertEquals(Boolean.FALSE, p.get("stopOnEntry"));
    }

    @Test
    void webClientsGetAFreshTokenAndNoConsoleFields() {
        BbjDebugLaunch dwc = new BbjDebugLaunch("/p/hello.bbj", List.of("x"), "/p", null,
            false, Console.IO, Client.DWC);
        Map<String, Object> p = dwc.toDapParameters("s");
        assertEquals("dwc", p.get("client"));
        assertTrue(dwc.debugToken().matches("[0-9a-f-]{36}"), dwc.debugToken());
        assertEquals(dwc.debugToken(), p.get("debugToken"));
        assertFalse(p.containsKey("console"));
        assertFalse(p.containsKey("args"));
        assertFalse(p.containsKey("cwd"));

        BbjDebugLaunch bui = new BbjDebugLaunch("/p/hello.bbj", List.of(), null, null,
            false, Console.WINDOW, Client.BUI);
        assertEquals("bui", bui.toDapParameters("s").get("client"));
        assertNotEquals(dwc.debugToken(), bui.debugToken());
    }

    @Test
    void aNonWebLaunchHasNoToken() {
        assertNull(new BbjDebugLaunch("/p/a.bbj", List.of(), null, null, false, Console.WINDOW, Client.BBJ)
            .debugToken());
    }

    private static final String TOKEN = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";

    @Test
    void theBrowserUrlAddsTheTokenAsTheFirstQueryParameter() {
        assertEquals("http://localhost:8888/webapp/hello?bbjdebug=" + TOKEN,
            BbjDebugLaunch.browserUrl("http://localhost:8888/webapp/hello", TOKEN));
        assertEquals("http://localhost:8888/apps/hello?bbjdebug=" + TOKEN,
            BbjDebugLaunch.browserUrl(" http://localhost:8888/apps/hello ", TOKEN));
    }

    @Test
    void theBrowserUrlKeepsAnExistingQueryAndFragment() {
        assertEquals("http://h/webapp/hello?lang=de&bbjdebug=" + TOKEN,
            BbjDebugLaunch.browserUrl("http://h/webapp/hello?lang=de", TOKEN));
        assertEquals("http://h/webapp/hello?bbjdebug=" + TOKEN + "#top",
            BbjDebugLaunch.browserUrl("http://h/webapp/hello#top", TOKEN));
    }

    @Test
    void aProgramPathWithWindowsSeparatorsMatchesTheVirtualFilePath() {
        assertTrue(BbjDebugLaunch.isSameProgram("C:/proj/orders.bbj", "C:\\proj\\orders.bbj"));
        assertTrue(BbjDebugLaunch.isSameProgram("/p/orders.bbj", "/p/orders.bbj"));
        assertFalse(BbjDebugLaunch.isSameProgram("C:/proj/orders.bbj", "C:\\proj\\invoices.bbj"));
        assertFalse(BbjDebugLaunch.isSameProgram("/p/orders.bbj", null));
        assertFalse(BbjDebugLaunch.isSameProgram("/p/orders.bbj", ""));
    }

    @Test
    void anAppUrlOnThisMachineHasNoRemoteHost() {
        for (String local : new String[] {"http://localhost:8888/webapp/hello", "https://LOCALHOST/apps/x",
                "http://127.0.0.1:8888/webapp/hello", "http://127.0.1.1/apps/x", "http://[::1]:8888/webapp/hello",
                " http://localhost:8888/apps/hello "}) {
            assertNull(BbjDebugLaunch.remoteHost(local), local);
        }
    }

    @Test
    void anAppUrlOnAnotherHostNamesThatHost() {
        assertEquals("bbj.example.com", BbjDebugLaunch.remoteHost("https://bbj.example.com/webapp/hello"));
        assertEquals("192.168.1.5", BbjDebugLaunch.remoteHost("http://192.168.1.5:8888/apps/hello"));
        assertEquals("[fe80::1]", BbjDebugLaunch.remoteHost("http://[fe80::1]:8888/apps/hello"));
        // No readable host: not local; the text is shown instead.
        assertEquals("http://exa mple/x", BbjDebugLaunch.remoteHost("http://exa mple/x"));
    }
}
