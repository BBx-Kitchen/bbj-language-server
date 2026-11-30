package com.basis.bbj.intellij.debug;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class BbjDebugRunConfigurationOptionsTest {

    /**
     * A field left empty in the Run/Debug Configurations dialog is stored as
     * {@code <option name="programArgs" />} and reads back as null. Before 2026-11-30 that null
     * reached ParametersListUtil.parse and every launch of such a configuration failed.
     */
    @Test
    void emptyStoredFieldsReadBackAsEmptyStringsNotNull() {
        BbjDebugRunConfigurationOptions o = new BbjDebugRunConfigurationOptions();
        o.setProgram(null);
        o.setProgramArgs(null);
        o.setWorkingDirectory(null);
        o.setConfigPath(null);
        o.setAppUrl(null);
        assertEquals("", o.getProgram());
        assertEquals("", o.getProgramArgs());
        assertEquals("", o.getWorkingDirectory());
        assertEquals("", o.getConfigPath());
        assertEquals("", o.getAppUrl());
    }

    @Test
    void storedValuesAreReturnedAsTheyAre() {
        BbjDebugRunConfigurationOptions o = new BbjDebugRunConfigurationOptions();
        o.setProgramArgs("1001 \"two words\"");
        assertEquals("1001 \"two words\"", o.getProgramArgs());
    }
}
