package com.basis.bbj.intellij.debug;

import com.intellij.execution.runners.RunConfigurationWithSuppressedDefaultRunAction;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertTrue;

/** The BBj Debug configuration is Debug only, also for IntelliJ's fallback Run runner. */
class BbjDebugRunConfigurationTest {

    @Test
    void theDefaultRunRunnerIsSuppressed() {
        // DefaultRunProgramRunner accepts every configuration for the Run executor unless it
        // implements this marker; without it, Run started an empty session that never ended.
        assertTrue(RunConfigurationWithSuppressedDefaultRunAction.class.isAssignableFrom(BbjDebugRunConfiguration.class),
            "BbjDebugRunConfiguration must implement RunConfigurationWithSuppressedDefaultRunAction");
    }
}
