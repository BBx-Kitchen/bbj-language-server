package com.basis.bbj.intellij.lsp;

import com.intellij.execution.configurations.ConfigurationFactory;
import com.intellij.execution.configurations.RunConfiguration;
import com.intellij.execution.configurations.RunConfigurationOptions;
import com.intellij.execution.process.ProcessHandler;
import com.intellij.execution.runners.ExecutionEnvironment;
import com.intellij.openapi.fileTypes.FileType;
import com.intellij.openapi.progress.ProgressIndicator;
import com.intellij.openapi.options.SettingsEditor;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import com.redhat.devtools.lsp4ij.dap.DAPDebugProcess;
import com.redhat.devtools.lsp4ij.dap.DebugAdapterManager;
import com.redhat.devtools.lsp4ij.dap.DebugMode;
import com.redhat.devtools.lsp4ij.dap.client.DAPClient;
import com.redhat.devtools.lsp4ij.dap.configurations.DAPRunConfigurationBase;
import com.redhat.devtools.lsp4ij.dap.configurations.DAPRunConfigurationOptionsBase;
import com.redhat.devtools.lsp4ij.dap.definitions.DebugAdapterServerDefinition;
import com.redhat.devtools.lsp4ij.dap.descriptors.DAPProcessTerminatedListener;
import com.redhat.devtools.lsp4ij.dap.descriptors.DebugAdapterDescriptor;
import com.redhat.devtools.lsp4ij.dap.descriptors.DebugAdapterDescriptorFactory;
import com.redhat.devtools.lsp4ij.dap.descriptors.ServerReadyConfig;
import com.redhat.devtools.lsp4ij.settings.ServerTrace;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import static com.basis.bbj.intellij.lsp.Lsp4ijClassFileMarkers.EXPERIMENTAL_DESCRIPTOR;
import static com.basis.bbj.intellij.lsp.Lsp4ijClassFileMarkers.referencesAnnotation;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Reflective signature canaries for every LSP4IJ DAP member the {@code debug} package overrides
 * or calls ({@code BbjDebugAdapterDescriptorFactory}, {@code BbjDebugAdapterDescriptor},
 * {@code BbjDebugRunConfiguration}, {@code BbjDebugRunConfigurationOptions}, {@code BbjDapClient}). Each lookup names
 * exact parameter and return types, so a signature change in a new LSP4IJ fails here, not in a
 * live debug session. Measured against the LSP4IJ 0.30.1 jar pinned in {@code build.gradle.kts}.
 * <p>
 * LSP4IJ's developer guide calls the whole DAP API experimental, but in the 0.30.1 class files
 * only {@link DebugAdapterDescriptorFactory} carries {@code @ApiStatus.Experimental} (on the
 * class). {@link #theExperimentalMarkersOnTheDapClassesAreExactlyTheMeasuredOnes} pins that, so
 * any change in marking forces a re-audit.
 */
class Lsp4ijDapCouplingCanaryTest {

    @Test
    void theExperimentalMarkersOnTheDapClassesAreExactlyTheMeasuredOnes() {
        // Exactly the class itself, no member (javap -v -p on the 0.30.1 jar, 2026-11-30: one
        // RuntimeInvisibleAnnotations ApiStatus$Experimental, on the class).
        assertEquals(java.util.Set.of("<class>"),
            Lsp4ijClassFileMarkers.declarationsAnnotatedWith(DebugAdapterDescriptorFactory.class, EXPERIMENTAL_DESCRIPTOR),
            "DebugAdapterDescriptorFactory's experimental markers changed -- the DAP API may have "
                + "graduated or narrowed; re-audit the debug package against the stable contract");
        for (Class<?> type : new Class<?>[] {
                DebugAdapterDescriptor.class, ServerReadyConfig.class, DAPProcessTerminatedListener.class,
                DAPRunConfigurationBase.class, DAPRunConfigurationOptionsBase.class,
                DebugAdapterManager.class, DebugMode.class, DebugAdapterServerDefinition.class}) {
            assertFalse(referencesAnnotation(type, EXPERIMENTAL_DESCRIPTOR),
                type.getSimpleName() + " is now marked experimental -- re-audit the debug package");
        }
    }

    @Test
    void theDescriptorMembersTheBbjDescriptorOverridesStillExist() throws Exception {
        Class<DebugAdapterDescriptor> d = DebugAdapterDescriptor.class;
        assertTrue(Modifier.isAbstract(d.getModifiers()));

        Constructor<DebugAdapterDescriptor> ctor = d.getConstructor(
            RunConfigurationOptions.class, ExecutionEnvironment.class, DebugAdapterServerDefinition.class);
        assertTrue(Modifier.isPublic(ctor.getModifiers()));

        Method startServer = d.getMethod("startServer");
        assertEquals(ProcessHandler.class, startServer.getReturnType());
        assertTrue(Modifier.isAbstract(startServer.getModifiers()),
            "startServer() must stay abstract -- the BBj descriptor returns a NopProcessHandler from it");

        // LSP4IJ calls startServer(DebugMode); for LAUNCH the 0.30.1 body calls startServer()
        // (checked with javap -c on 2026-11-27). The BBj descriptor relies on that and does not
        // override this one; if it became final or abstract the delegation must be re-checked.
        Method startServerForMode = d.getMethod("startServer", DebugMode.class);
        assertEquals(ProcessHandler.class, startServerForMode.getReturnType());
        assertFalse(Modifier.isAbstract(startServerForMode.getModifiers()));

        assertOverridable(d, "getDapParameters", Map.class);
        assertTrue(Modifier.isAbstract(d.getMethod("getDapParameters").getModifiers()));
        assertOverridable(d, "getServerReadyConfig", ServerReadyConfig.class, DebugMode.class);
        assertOverridable(d, "getDebugMode", DebugMode.class);
        assertOverridable(d, "getFileType", FileType.class);
        assertOverridable(d, "isDebuggableFile", boolean.class, VirtualFile.class, Project.class);

        assertProtectedField(d, "options", RunConfigurationOptions.class);
        assertProtectedField(d, "environment", ExecutionEnvironment.class);
    }

    @Test
    void theAttachMembersTheBbjDescriptorCallsStillExist() throws Exception {
        Constructor<ServerReadyConfig> ctor = ServerReadyConfig.class.getConstructor(String.class, int.class);
        assertTrue(Modifier.isPublic(ctor.getModifiers()),
            "ServerReadyConfig(String address, int port) -- how LSP4IJ learns the BBjServices socket");

        Method attach = DAPProcessTerminatedListener.class.getMethod("attach", ProcessHandler.class);
        assertTrue(Modifier.isStatic(attach.getModifiers()));
        assertEquals(void.class, attach.getReturnType());

        assertNotNull(DebugMode.valueOf("LAUNCH"));
    }

    @Test
    void theFactoryMembersTheBbjFactoryOverridesStillExist() throws Exception {
        Class<DebugAdapterDescriptorFactory> f = DebugAdapterDescriptorFactory.class;
        assertOverridable(f, "createDebugAdapterDescriptor", DebugAdapterDescriptor.class,
            RunConfigurationOptions.class, ExecutionEnvironment.class);
        assertOverridable(f, "isDebuggableFile", boolean.class, VirtualFile.class, Project.class);
        assertOverridable(f, "prepareConfiguration", boolean.class,
            RunConfiguration.class, VirtualFile.class, Project.class);
        assertOverridable(f, "canRun", boolean.class, String.class);

        Method getServerDefinition = f.getMethod("getServerDefinition");
        assertEquals(DebugAdapterServerDefinition.class, getServerDefinition.getReturnType());
    }

    @Test
    void theRunConfigurationMembersTheBbjConfigurationUsesStillExist() throws Exception {
        Class<?> c = DAPRunConfigurationBase.class;
        Constructor<?> ctor = c.getDeclaredConstructor(Project.class, ConfigurationFactory.class, String.class);
        assertTrue(Modifier.isProtected(ctor.getModifiers()) || Modifier.isPublic(ctor.getModifiers()));

        Method getDebugAdapterServer = c.getDeclaredMethod("getDebugAdapterServer");
        assertEquals(DebugAdapterServerDefinition.class, getDebugAdapterServer.getReturnType());
        assertTrue(Modifier.isAbstract(getDebugAdapterServer.getModifiers()),
            "getDebugAdapterServer() must stay abstract -- the BBj configuration names its server by id");

        assertOverridable(c, "canRun", boolean.class, String.class);
        assertOverridable(c, "getConfigurationEditor", SettingsEditor.class);

        assertTrue(RunConfigurationOptions.class.isAssignableFrom(DAPRunConfigurationOptionsBase.class));
        assertTrue(Modifier.isPublic(DAPRunConfigurationOptionsBase.class.getConstructor().getModifiers()));
        assertFalse(Modifier.isFinal(DAPRunConfigurationOptionsBase.class.getModifiers()));
    }

    /**
     * {@code BbjDebugAdapterDescriptor.createClient} returns {@code BbjDapClient} for the top-level
     * session, which wraps {@code connectToServer}: for DWC/BUI it chains the browser onto it, and
     * a failure becomes a message without Java class names. The browser relies on LSP4IJ
     * completing that future after the {@code launch} and {@code configurationDone} responses
     * (0.30.1, {@code CompletableFuture.allOf} in {@code DAPClient.initialize}); the message relies
     * on {@code DAPDebugProcess$1.run} stopping a cancelled session without printing, and on the public {@code DAPDebugProcess.print}. A
     * reflective check cannot see either, so a changed signature here means re-checking both in
     * the source.
     */
    @Test
    void theClientMembersTheBbjDapClientUsesStillExist() throws Exception {
        assertFalse(Modifier.isFinal(DAPClient.class.getModifiers()), "DAPClient must stay subclassable");
        Constructor<DAPClient> ctor = DAPClient.class.getConstructor(DAPDebugProcess.class, Map.class,
            boolean.class, DebugMode.class, ServerTrace.class, DAPClient.class);
        assertTrue(Modifier.isPublic(ctor.getModifiers()));
        assertOverridable(DAPClient.class, "connectToServer", CompletableFuture.class, ProgressIndicator.class);

        // BbjDapClient prints its own line for a session that did not start.
        Method print = DAPDebugProcess.class.getMethod("print", String.class,
            com.intellij.execution.ui.ConsoleViewContentType.class);
        assertTrue(Modifier.isPublic(print.getModifiers()));
        assertEquals(void.class, print.getReturnType());

        assertOverridable(DebugAdapterDescriptor.class, "createClient", DAPClient.class, DAPDebugProcess.class,
            Map.class, boolean.class, DebugMode.class, ServerTrace.class, DAPClient.class);

        for (Class<?> type : new Class<?>[] {DAPClient.class, DAPDebugProcess.class, ServerTrace.class}) {
            assertFalse(referencesAnnotation(type, EXPERIMENTAL_DESCRIPTOR),
                type.getSimpleName() + " is now marked experimental -- re-audit BbjDapClient");
        }
    }

    @Test
    void theServerLookupTheBbjConfigurationCallsStillExists() throws Exception {
        Method getInstance = DebugAdapterManager.class.getMethod("getInstance");
        assertTrue(Modifier.isStatic(getInstance.getModifiers()));
        assertEquals(DebugAdapterManager.class, getInstance.getReturnType());

        Method byId = DebugAdapterManager.class.getMethod("getDebugAdapterServerById", String.class);
        assertEquals(DebugAdapterServerDefinition.class, byId.getReturnType());
    }

    private static void assertOverridable(Class<?> type, String name, Class<?> returnType, Class<?>... params)
            throws NoSuchMethodException {
        Method m = type.getMethod(name, params);
        assertEquals(returnType, m.getReturnType(), type.getSimpleName() + "." + name + " changed its return type");
        assertFalse(Modifier.isFinal(m.getModifiers()),
            type.getSimpleName() + "." + name + " must stay overridable -- the debug package overrides it");
    }

    private static void assertProtectedField(Class<?> type, String name, Class<?> fieldType) throws NoSuchFieldException {
        Field field = type.getDeclaredField(name);
        assertEquals(fieldType, field.getType());
        assertTrue(Modifier.isProtected(field.getModifiers()) || Modifier.isPublic(field.getModifiers()),
            type.getSimpleName() + "." + name + " must stay visible to subclasses -- the BBj descriptor reads it");
    }
}
