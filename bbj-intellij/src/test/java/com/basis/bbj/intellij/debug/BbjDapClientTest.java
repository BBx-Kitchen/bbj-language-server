package com.basis.bbj.intellij.debug;

import org.eclipse.lsp4j.jsonrpc.ResponseErrorException;
import org.eclipse.lsp4j.jsonrpc.messages.ResponseError;
import org.eclipse.lsp4j.jsonrpc.messages.ResponseErrorCode;
import org.junit.jupiter.api.Test;

import java.net.ConnectException;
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
    void aCauseWithoutMessageIsNamedBySimpleClassName() {
        Throwable seen = new CompletionException(new IllegalStateException());
        assertEquals("The BBj debug session did not start: IllegalStateException",
            BbjDapClient.startFailureMessage(seen));
    }
}
