package com.basis.bbj.intellij.debug;

import com.intellij.xdebugger.XDebugSession;
import org.eclipse.lsp4j.jsonrpc.ResponseErrorException;
import org.eclipse.lsp4j.jsonrpc.messages.ResponseError;
import org.eclipse.lsp4j.jsonrpc.messages.ResponseErrorCode;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Proxy;
import java.net.ConnectException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutionException;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

class BbjDapClientTest {

    private static ResponseErrorException refused() {
        return new ResponseErrorException(
            new ResponseError(ResponseErrorCode.InternalError, "launch: not authorized", null));
    }

    @Test
    void aRefusedLaunchAddsNoLineBecauseTheServersMessageIsAlreadyShown() {
        // The wrapping seen in IntelliJ on 2026-11-27: the server's error response inside an
        // ExecutionException inside a CompletionException.
        Throwable seen = new CompletionException(new ExecutionException(refused()));
        assertNull(BbjDapClient.startFailureMessage(seen));
    }

    @Test
    void aCancelledConnectAddsNoLine() {
        // The user stopped the session while it connected; not "...did not start: CancellationException".
        assertNull(BbjDapClient.startFailureMessage(new CancellationException()));
        assertNull(BbjDapClient.startFailureMessage(new CompletionException(new CancellationException("stopped"))));
    }

    @Test
    void anyOtherFailureGivesTheInnermostMessage() {
        Throwable seen = new CompletionException(new ConnectException("Connection refused"));
        assertEquals("The BBj debug session did not start: Connection refused",
            BbjDapClient.startFailureMessage(seen));
    }

    @Test
    void enablePauseSwitchesOnIntelliJsPauseAction() {
        // LSP4IJ 0.30.1 never calls setPauseActionSupported, so IntelliJ showed no Pause
        // (2026-11-30). A proxy records the calls; XDebugSession is an interface.
        List<String> calls = new ArrayList<>();
        XDebugSession session = (XDebugSession) Proxy.newProxyInstance(
            XDebugSession.class.getClassLoader(), new Class<?>[] {XDebugSession.class},
            (proxy, method, args) -> {
                calls.add(method.getName() + (args == null ? "" : List.of(args)));
                return null;
            });
        BbjDapClient.enablePause(session);
        assertEquals(List.of("setPauseActionSupported[true]"), calls);
    }

    @Test
    void aCauseWithoutMessageIsNamedBySimpleClassName() {
        Throwable seen = new CompletionException(new IllegalStateException());
        assertEquals("The BBj debug session did not start: IllegalStateException",
            BbjDapClient.startFailureMessage(seen));
    }
}
