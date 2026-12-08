package com.basis.bbj.intellij.ui;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

class BbjRestartServerActionTest {

    @Test
    void aServerStartedOnceKeepsTheRestartEnabledWithoutAskingTheIndex() {
        // Crash recovery: the server may be down now, and the index may be rebuilding.
        assertTrue(BbjRestartServerAction.isRestartEnabled(true, true, () -> fail("index queried")));
        assertTrue(BbjRestartServerAction.isRestartEnabled(true, false, () -> fail("index queried")));
    }

    @Test
    void otherwiseOnlyAProjectWithBbjFilesEnablesIt() {
        assertTrue(BbjRestartServerAction.isRestartEnabled(false, false, () -> true));
        assertFalse(BbjRestartServerAction.isRestartEnabled(false, false, () -> false));
    }

    @Test
    void inDumbModeTheIndexIsNotAsked() {
        assertFalse(BbjRestartServerAction.isRestartEnabled(false, true, () -> fail("index queried in dumb mode")));
    }
}
