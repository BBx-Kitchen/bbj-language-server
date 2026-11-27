package com.basis.bbj.intellij.debug;

import com.intellij.openapi.components.StoredProperty;
import com.redhat.devtools.lsp4ij.dap.configurations.DAPRunConfigurationOptionsBase;

/**
 * What a BBj Debug run configuration stores. Field names are the persisted names in the
 * project's run configuration XML; renaming one loses the stored value.
 */
public class BbjDebugRunConfigurationOptions extends DAPRunConfigurationOptionsBase {

    private final StoredProperty<String> program = string("").provideDelegate(this, "program");
    private final StoredProperty<String> programArgs = string("").provideDelegate(this, "programArgs");
    private final StoredProperty<String> workingDirectory = string("").provideDelegate(this, "workingDirectory");
    private final StoredProperty<String> configPath = string("").provideDelegate(this, "configPath");
    private final StoredProperty<Boolean> stopOnEntry = property(false).provideDelegate(this, "stopOnEntry");
    private final StoredProperty<String> console = string(BbjDebugLaunch.Console.WINDOW.name()).provideDelegate(this, "console");
    private final StoredProperty<String> client = string(BbjDebugLaunch.Client.BBJ.name()).provideDelegate(this, "client");
    private final StoredProperty<String> appUrl = string("").provideDelegate(this, "appUrl");

    public String getProgram() { return program.getValue(this); }
    public void setProgram(String v) { program.setValue(this, v); }

    /** Program arguments as typed, split like a command line when the program is launched. */
    public String getProgramArgs() { return programArgs.getValue(this); }
    public void setProgramArgs(String v) { programArgs.setValue(this, v); }

    public String getWorkingDirectory() { return workingDirectory.getValue(this); }
    public void setWorkingDirectory(String v) { workingDirectory.setValue(this, v); }

    /** config.bbx for this program; empty means the BBj settings' config path, then BBj's own. */
    public String getConfigPath() { return configPath.getValue(this); }
    public void setConfigPath(String v) { configPath.setValue(this, v); }

    public boolean isStopOnEntry() { return stopOnEntry.getValue(this); }
    public void setStopOnEntry(boolean v) { stopOnEntry.setValue(this, v); }

    public BbjDebugLaunch.Console getConsole() {
        return parse(BbjDebugLaunch.Console.class, console.getValue(this), BbjDebugLaunch.Console.WINDOW);
    }
    public void setConsole(BbjDebugLaunch.Console v) { console.setValue(this, v.name()); }

    public BbjDebugLaunch.Client getClient() {
        return parse(BbjDebugLaunch.Client.class, client.getValue(this), BbjDebugLaunch.Client.BBJ);
    }
    public void setClient(BbjDebugLaunch.Client v) { client.setValue(this, v.name()); }

    /** For DWC/BUI: the app's URL from Enterprise Manager, e.g. http://localhost:8888/webapp/hello. */
    public String getAppUrl() { return appUrl.getValue(this); }
    public void setAppUrl(String v) { appUrl.setValue(this, v); }

    private static <E extends Enum<E>> E parse(Class<E> type, String value, E fallback) {
        try {
            return value == null ? fallback : Enum.valueOf(type, value);
        } catch (IllegalArgumentException e) {
            return fallback;
        }
    }
}
