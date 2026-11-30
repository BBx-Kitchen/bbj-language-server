package com.basis.bbj.intellij.debug;

import com.redhat.devtools.lsp4ij.settings.ServerTrace;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class BbjDebugAdapterDescriptorTest {

    @Test
    void theTraceNeverGoesAboveMessagesSoTheSecretIsNotPrinted() {
        assertEquals(ServerTrace.messages, BbjDebugAdapterDescriptor.capTrace(ServerTrace.verbose));
        assertEquals(ServerTrace.messages, BbjDebugAdapterDescriptor.capTrace(ServerTrace.messages));
        assertEquals(ServerTrace.off, BbjDebugAdapterDescriptor.capTrace(ServerTrace.off));
    }

    @Test
    void everyTraceLevelIsKnown() {
        // A new level above verbose would need its own decision in capTrace.
        assertEquals(3, ServerTrace.values().length);
    }
}
