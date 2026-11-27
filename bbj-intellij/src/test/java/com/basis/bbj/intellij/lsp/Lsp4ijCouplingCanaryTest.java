package com.basis.bbj.intellij.lsp;

import com.intellij.icons.AllIcons;
import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.psi.PsiFile;
import com.redhat.devtools.lsp4ij.LanguageServerFactory;
import com.redhat.devtools.lsp4ij.LanguageServerManager;
import com.redhat.devtools.lsp4ij.ServerStatus;
import com.redhat.devtools.lsp4ij.client.LanguageClientImpl;
import com.redhat.devtools.lsp4ij.client.features.LSPClientFeatures;
import com.redhat.devtools.lsp4ij.client.features.LSPCompletionFeature;
import com.redhat.devtools.lsp4ij.client.features.LSPDocumentLinkFeature;
import com.redhat.devtools.lsp4ij.client.features.LSPFormattingFeature;
import com.redhat.devtools.lsp4ij.commands.CommandExecutor;
import com.redhat.devtools.lsp4ij.commands.LSPCommand;
import com.redhat.devtools.lsp4ij.commands.LSPCommandAction;
import com.redhat.devtools.lsp4ij.server.OSProcessStreamConnectionProvider;
import com.redhat.devtools.lsp4ij.server.StreamConnectionProvider;
import org.eclipse.lsp4j.CompletionItem;
import org.eclipse.lsp4j.CompletionItemKind;
import org.eclipse.lsp4j.InitializeParams;
import org.jetbrains.annotations.ApiStatus;
import org.junit.jupiter.api.Test;

import javax.swing.Icon;
import java.lang.annotation.Retention;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import static com.basis.bbj.intellij.lsp.Lsp4ijClassFileMarkers.EXPERIMENTAL_DESCRIPTOR;
import static com.basis.bbj.intellij.lsp.Lsp4ijClassFileMarkers.referencesAnnotation;
import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Reflective signature canaries and class-file marker assertions for every LSP4IJ member this
 * plugin overrides or calls (#544, closing #554 as a subset). Every lookup names its
 * exact parameter and return types, so a breaking signature change fails a test here instead of
 * failing only at run time in a live IDE. Measured against the LSP4IJ 0.21.0 jar pinned in
 * {@code build.gradle.kts}; bumping that pin should re-run this whole class against the new jar.
 */
class Lsp4ijCouplingCanaryTest {

    @Test
    void theExperimentalMarkerIsRetainedInTheClassFileOnlyWhichIsWhyThisTestReadsBytecode() {
        Retention retention = ApiStatus.Experimental.class.getAnnotation(Retention.class);
        assertNotNull(retention, "ApiStatus.Experimental must itself carry a @Retention meta-annotation");
        assertEquals(java.lang.annotation.RetentionPolicy.CLASS, retention.value(),
            "ApiStatus.Experimental has class-file-only retention, which is why the rest of this "
                + "class reads bytecode instead of calling isAnnotationPresent");

        // The trap, made executable: a runtime annotation lookup answers false whether or not the
        // marker is present on a class with CLASS retention. LSPCompletionFeature genuinely does
        // carry the marker (see theThreeFeatureClassesStillCarryTheExperimentalMarker below), yet
        // this reflective check reports it absent -- proving why the rest of this class must read
        // the class file instead of trusting isAnnotationPresent.
        assertFalse(LSPCompletionFeature.class.isAnnotationPresent(ApiStatus.Experimental.class),
            "a runtime annotation lookup for a CLASS-retention marker always answers false, even "
                + "though the class file itself references the descriptor");
    }

    @Test
    void theThreeFeatureClassesStillCarryTheExperimentalMarker() {
        // The literal #554 acceptance target: these three classes were experimental when #554 was
        // filed. A false here means the vendor graduated the API to stable, and every canary in
        // this class needs a deliberate re-audit against the new, non-experimental contract.
        assertTrue(referencesAnnotation(LSPCompletionFeature.class, EXPERIMENTAL_DESCRIPTOR),
            "LSPCompletionFeature no longer references the experimental marker -- re-audit #554");
        assertTrue(referencesAnnotation(LSPClientFeatures.class, EXPERIMENTAL_DESCRIPTOR),
            "LSPClientFeatures no longer references the experimental marker -- re-audit #554");
        assertTrue(referencesAnnotation(LSPDocumentLinkFeature.class, EXPERIMENTAL_DESCRIPTOR),
            "LSPDocumentLinkFeature no longer references the experimental marker -- re-audit #554");
    }

    @Test
    void theFormattingFeatureClassStillCarriesTheExperimentalMarker() {
        assertTrue(referencesAnnotation(LSPFormattingFeature.class, EXPERIMENTAL_DESCRIPTOR),
            "LSPFormattingFeature no longer references the experimental marker -- the vendor "
                + "graduated the API and the formatting switch needs a re-audit");
    }

    @Test
    void theFormattingFeatureMembersTheSwitchReliesOnStillExist() throws NoSuchMethodException {
        Method setFormattingFeature = LSPClientFeatures.class.getMethod(
            "setFormattingFeature", LSPFormattingFeature.class);
        assertEquals(LSPClientFeatures.class, setFormattingFeature.getReturnType(),
            "LSPClientFeatures.setFormattingFeature(LSPFormattingFeature) no longer returns "
                + "LSPClientFeatures -- the factory's builder chain depends on it");

        Method getFormattingFeature = LSPClientFeatures.class.getMethod("getFormattingFeature");
        assertEquals(LSPFormattingFeature.class, getFormattingFeature.getReturnType(),
            "LSPClientFeatures.getFormattingFeature() no longer returns LSPFormattingFeature");

        for (String name : new String[] {
                "isEnabled", "isSupported", "isFormattingSupported", "isRangeFormattingSupported"}) {
            Method check = LSPFormattingFeature.class.getMethod(name, PsiFile.class);
            assertEquals(boolean.class, check.getReturnType(),
                "LSPFormattingFeature." + name + "(PsiFile) no longer returns boolean");
            assertTrue(Modifier.isPublic(check.getModifiers()),
                "LSPFormattingFeature." + name + " must stay public -- the factory overrides it");
            assertFalse(Modifier.isFinal(check.getModifiers()),
                "LSPFormattingFeature." + name + " must stay overridable -- the formatting switch "
                    + "depends on overriding it");
        }
    }

    @Test
    void theOtherCoupledVendorClassesCarryNoExperimentalMarker() {
        // Asserting the absences too, not just the presences: a newly-marked class here also
        // means a deliberate re-audit, since this plugin relies on these members staying stable.
        assertFalse(referencesAnnotation(LanguageClientImpl.class, EXPERIMENTAL_DESCRIPTOR),
            "LanguageClientImpl is now marked experimental -- re-audit this coupling");
        // LSP4IJ 0.30.1 added per-workspace-folder overloads of the two factory methods and
        // marked only those experimental. BbjLanguageServerFactory implements the Project-only
        // methods, which stay unmarked (re-audited 2026-11-27 for the 0.21.0 -> 0.30.1 raise).
        // Any other marking -- the class, or a method this plugin implements -- still trips this.
        assertEquals(java.util.Set.of(
                "createConnectionProvider(Lcom/intellij/openapi/project/Project;"
                    + "Lorg/eclipse/lsp4j/WorkspaceFolder;)"
                    + "Lcom/redhat/devtools/lsp4ij/server/StreamConnectionProvider;",
                "createLanguageClient(Lcom/intellij/openapi/project/Project;"
                    + "Lorg/eclipse/lsp4j/WorkspaceFolder;)"
                    + "Lcom/redhat/devtools/lsp4ij/client/LanguageClientImpl;"),
            Lsp4ijClassFileMarkers.declarationsAnnotatedWith(LanguageServerFactory.class, EXPERIMENTAL_DESCRIPTOR),
            "LanguageServerFactory's experimental markers changed -- re-audit this coupling");
        // LSP4IJ 0.30.1 marked experimental only its new per-workspace-folder and multi-server
        // lookups. This plugin calls the single-server forms -- getServerStatus(String),
        // start(String, StartOptions), stop(String, StopOptions), getLanguageServer(String) --
        // which stay unmarked (re-audited 2026-11-27 for the 0.21.0 -> 0.30.1 raise).
        assertEquals(java.util.Set.of(
                "getServerStatus(Ljava/lang/String;Lorg/eclipse/lsp4j/WorkspaceFolder;)"
                    + "Lcom/redhat/devtools/lsp4ij/ServerStatus;",
                "start(Ljava/lang/String;Lorg/eclipse/lsp4j/WorkspaceFolder;"
                    + "Lcom/redhat/devtools/lsp4ij/LanguageServerManager$StartOptions;)V",
                "stop(Ljava/lang/String;Lorg/eclipse/lsp4j/WorkspaceFolder;"
                    + "Lcom/redhat/devtools/lsp4ij/LanguageServerManager$StopOptions;)V",
                "getLanguageServer(Ljava/lang/String;Lcom/intellij/openapi/vfs/VirtualFile;)"
                    + "Ljava/util/concurrent/CompletableFuture;",
                "getLanguageServers(Ljava/lang/String;)Ljava/util/concurrent/CompletableFuture;"),
            Lsp4ijClassFileMarkers.declarationsAnnotatedWith(LanguageServerManager.class, EXPERIMENTAL_DESCRIPTOR),
            "LanguageServerManager's experimental markers changed -- re-audit this coupling");
        assertFalse(referencesAnnotation(ServerStatus.class, EXPERIMENTAL_DESCRIPTOR),
            "ServerStatus is now marked experimental -- re-audit this coupling");
        assertFalse(referencesAnnotation(StreamConnectionProvider.class, EXPERIMENTAL_DESCRIPTOR),
            "StreamConnectionProvider is now marked experimental -- re-audit this coupling");
        assertFalse(referencesAnnotation(OSProcessStreamConnectionProvider.class, EXPERIMENTAL_DESCRIPTOR),
            "OSProcessStreamConnectionProvider is now marked experimental -- re-audit this coupling");
        // Measured directly against the pinned 0.21.0 jar's class files (#650): none of the three
        // commands-package classes this plan couples to reference the experimental descriptor
        // anywhere in their constant pool.
        assertFalse(referencesAnnotation(LSPCommandAction.class, EXPERIMENTAL_DESCRIPTOR),
            "LSPCommandAction is now marked experimental -- re-audit this coupling");
        assertFalse(referencesAnnotation(LSPCommand.class, EXPERIMENTAL_DESCRIPTOR),
            "LSPCommand is now marked experimental -- re-audit this coupling");
        assertFalse(referencesAnnotation(CommandExecutor.class, EXPERIMENTAL_DESCRIPTOR),
            "CommandExecutor is now marked experimental -- re-audit this coupling");
    }

    /**
     * Pins the four LSP4IJ command-dispatch members {@link com.basis.bbj.intellij.actions.BbjOpenComposerAtAction}
     * relies on (#650): {@code LSPCommandAction.commandPerformed} exists and is abstract,
     * {@code getCommandPerformedThread} exists and is overridable (not final), {@code LSPCommand.getArgumentAt}
     * exists, and {@code CommandExecutor.LSP_COMMAND} exists.
     */
    @Test
    void theCommandDispatchMembersTheCueActionReliesOnStillExist() throws NoSuchMethodException, NoSuchFieldException {
        Method commandPerformed = LSPCommandAction.class.getDeclaredMethod(
            "commandPerformed", LSPCommand.class, AnActionEvent.class);
        assertEquals(void.class, commandPerformed.getReturnType());
        assertTrue(Modifier.isAbstract(commandPerformed.getModifiers()),
            "commandPerformed must stay abstract -- the cue action's override must remain mandatory");

        Method getCommandPerformedThread = LSPCommandAction.class.getDeclaredMethod("getCommandPerformedThread");
        assertEquals(ActionUpdateThread.class, getCommandPerformedThread.getReturnType());
        assertFalse(Modifier.isFinal(getCommandPerformedThread.getModifiers()),
            "getCommandPerformedThread must stay overridable -- the cue action pins it to EDT");

        Method getArgumentAt = LSPCommand.class.getMethod("getArgumentAt", int.class, Class.class);
        assertNotNull(getArgumentAt);

        assertNotNull(CommandExecutor.class.getField("LSP_COMMAND"));
    }

    @Test
    void exercisingGetIconTheLSPClientFeaturesBuilderChainAndLSPDocumentLinkFeatureIsSupported() throws NoSuchMethodException {
        Method getIcon = LSPCompletionFeature.class.getMethod("getIcon", CompletionItem.class);
        assertEquals(Icon.class, getIcon.getReturnType());
        assertTrue(Modifier.isPublic(getIcon.getModifiers()));

        Method initializeParams = LSPClientFeatures.class.getMethod("initializeParams", InitializeParams.class);
        assertEquals(void.class, initializeParams.getReturnType());

        Method setDocumentLinkFeature = LSPClientFeatures.class.getMethod(
            "setDocumentLinkFeature", LSPDocumentLinkFeature.class);
        assertEquals(LSPClientFeatures.class, setDocumentLinkFeature.getReturnType());

        Method setCompletionFeature = LSPClientFeatures.class.getMethod(
            "setCompletionFeature", LSPCompletionFeature.class);
        assertEquals(LSPClientFeatures.class, setCompletionFeature.getReturnType());

        Method isSupported = LSPDocumentLinkFeature.class.getMethod("isSupported", PsiFile.class);
        assertEquals(boolean.class, isSupported.getReturnType());
        assertTrue(Modifier.isPublic(isSupported.getModifiers()));
    }

    @Test
    void thePerFileEnabledCheckTheTokenizedFilterOverridesStillExists() throws NoSuchMethodException {
        Method isEnabled = LSPClientFeatures.class.getMethod("isEnabled", VirtualFile.class);
        assertEquals(boolean.class, isEnabled.getReturnType(),
            "LSPClientFeatures.isEnabled(VirtualFile) no longer returns boolean -- the factory "
                + "relies on overriding it to keep tokenized files away from the server");
        assertFalse(Modifier.isFinal(isEnabled.getModifiers()),
            "LSPClientFeatures.isEnabled(VirtualFile) must stay overridable");
    }

    @Test
    void theCompletionFeatureIsAssignableFromOurSubclass() {
        assertTrue(LSPCompletionFeature.class.isAssignableFrom(BbjCompletionFeature.class));
        assertTrue(LanguageClientImpl.class.isAssignableFrom(BbjLanguageClient.class));
        assertTrue(OSProcessStreamConnectionProvider.class.isAssignableFrom(BbjLanguageServer.class));
        assertTrue(LanguageServerFactory.class.isAssignableFrom(BbjLanguageServerFactory.class));
    }

    /**
     * A probe, not a behavioural assertion: touches one concrete platform icon field and, if that
     * succeeds, constructs {@link BbjCompletionFeature} and calls {@code getIcon} once. Whether
     * this passes or throws headless decides whether the fuller icon-behaviour test is writable at
     * all (the outcome either way is recorded in the plan's SUMMARY).
     */
    @Test
    void theIconMappingProbe() {
        assertDoesNotThrow(() -> {
            Icon probeIcon = AllIcons.Nodes.Method;
            assertNotNull(probeIcon, "AllIcons.Nodes.Method resolved to null");

            BbjCompletionFeature feature = new BbjCompletionFeature();
            CompletionItem item = new CompletionItem();
            item.setKind(CompletionItemKind.Method);
            item.setDetail(null);
            Icon icon = feature.getIcon(item);
            assertNotNull(icon, "getIcon returned null for a mapped kind");
        });
    }

    /**
     * The probe above passed headless, so this behavioural test is writable. Covers every kind
     * {@link BbjCompletionFeature#getIcon} maps to a concrete icon
     * field, with and without the Java-interop detail heuristic. Deliberately excludes the default
     * branch (delegates to the vendor superclass) and the null-kind early return -- both need a
     * running {@code Application} to resolve, which is exactly the branch this probe could not
     * reach headless.
     */
    @Test
    void theIconMappingCoversEveryKindItMapsExplicitlyWithAndWithoutTheJavaInteropDetail() {
        BbjCompletionFeature feature = new BbjCompletionFeature();

        // Every kind the plain (non-Java-interop) switch maps to a concrete icon field.
        CompletionItemKind[] mappedKinds = {
            CompletionItemKind.Function, CompletionItemKind.Method, CompletionItemKind.Class,
            CompletionItemKind.Interface, CompletionItemKind.Variable, CompletionItemKind.Field,
            CompletionItemKind.Property, CompletionItemKind.Keyword, CompletionItemKind.Constant,
            CompletionItemKind.Enum, CompletionItemKind.EnumMember, CompletionItemKind.Module,
            CompletionItemKind.Snippet, CompletionItemKind.Event,
        };
        for (CompletionItemKind kind : mappedKinds) {
            CompletionItem item = new CompletionItem();
            item.setKind(kind);
            Icon icon = feature.getIcon(item);
            assertNotNull(icon, "getIcon returned null for mapped kind " + kind);
        }

        // The four kinds isJavaInteropCompletion recognises. Measured directly against
        // BbjCompletionFeature.getIcon rather than assumed: a Java-interop detail is expected to
        // select a different icon than a null detail for Class, Method and Function, but NOT for
        // Interface -- its Java-interop branch maps to the identical AllIcons.Nodes.Interface field
        // as its plain branch, so a detail never changes Interface's icon. This is recorded as a
        // discrepancy from the plan's literal wording in the plan's SUMMARY.
        Map<CompletionItemKind, Boolean> detailChangesIcon = Map.of(
            CompletionItemKind.Class, true,
            CompletionItemKind.Interface, false,
            CompletionItemKind.Method, true,
            CompletionItemKind.Function, true
        );
        for (Map.Entry<CompletionItemKind, Boolean> entry : detailChangesIcon.entrySet()) {
            CompletionItemKind kind = entry.getKey();
            boolean expectDifferent = entry.getValue();

            CompletionItem withoutDetail = new CompletionItem();
            withoutDetail.setKind(kind);
            withoutDetail.setDetail(null);
            Icon iconWithoutDetail = feature.getIcon(withoutDetail);

            CompletionItem withJavaDetail = new CompletionItem();
            withJavaDetail.setKind(kind);
            withJavaDetail.setDetail("java.lang.String");
            Icon iconWithJavaDetail = feature.getIcon(withJavaDetail);

            CompletionItem withUnrelatedDetail = new CompletionItem();
            withUnrelatedDetail.setKind(kind);
            withUnrelatedDetail.setDetail("a plain BBj detail with none of the heuristic substrings");
            Icon iconWithUnrelatedDetail = feature.getIcon(withUnrelatedDetail);

            if (expectDifferent) {
                assertNotSame(iconWithoutDetail, iconWithJavaDetail,
                    "expected a Java-interop detail to change the icon for kind " + kind);
            } else {
                assertSame(iconWithoutDetail, iconWithJavaDetail,
                    "expected kind " + kind + "'s Java-interop branch to map to the same icon field "
                        + "as its plain branch");
            }
            assertSame(iconWithoutDetail, iconWithUnrelatedDetail,
                "a detail matching none of the heuristic's substrings must select the same icon as "
                    + "a null detail for kind " + kind);
        }
    }

    @Test
    void theServerStatusConstantsThisPluginBranchesOnStillExist() {
        // Look each up by name so a rename fails; the plugin branches on exactly these four.
        for (String name : new String[] {"stopped", "starting", "started", "stopping"}) {
            assertDoesNotThrow(() -> ServerStatus.valueOf(name),
                "ServerStatus no longer declares the constant '" + name + "' this plugin branches on");
        }
        // Measured against the 0.21.0 jar: nine constants exist today, not the four this plugin
        // branches on -- five install-lifecycle states (none, checking_installed, installing,
        // installed, not_installed) were added upstream since #554 was filed. Asserting the full
        // count, not just the four this plugin uses, means a tenth constant is also noticed.
        assertEquals(9, ServerStatus.values().length,
            "ServerStatus's constant count changed since it was last measured -- re-audit whether "
                + "this plugin needs to branch on the new value(s)");
    }

    @Test
    void theLanguageServerManagerMembersThisPluginCallsStillExist() throws NoSuchMethodException {
        Method getInstance = LanguageServerManager.class.getMethod("getInstance",
            com.intellij.openapi.project.Project.class);
        assertEquals(LanguageServerManager.class, getInstance.getReturnType());

        Method start = LanguageServerManager.class.getMethod("start", String.class);
        assertEquals(void.class, start.getReturnType());

        Method stop = LanguageServerManager.class.getMethod("stop", String.class,
            LanguageServerManager.StopOptions.class);
        assertEquals(void.class, stop.getReturnType());

        Method setWillDisable = LanguageServerManager.StopOptions.class.getMethod(
            "setWillDisable", boolean.class);
        assertEquals(LanguageServerManager.StopOptions.class, setWillDisable.getReturnType());

        Method getLanguageServer = LanguageServerManager.class.getMethod("getLanguageServer", String.class);
        assertEquals(CompletableFuture.class, getLanguageServer.getReturnType());
    }

    /**
     * Measures, against the pinned jar rather than against the vendor's prose, the option defaults
     * this plugin's restart path depends on.
     *
     * <p>{@code StopOptions.DEFAULT.willDisable} is {@code true}: the one-argument
     * {@code stop(String)} convenience does not merely stop a server, it disables the server
     * definition, either via {@code stopAndDisable()} on a registered wrapper or via
     * {@code setEnabled(false)} on the definition when none is registered. Nothing in
     * {@code start(...)} re-enables a definition directly — {@code willEnable} only decides whether
     * a disabled definition throws instead of starting — so the re-enable happens solely as a side
     * effect of restarting an already-registered wrapper, and {@code forceStart} being {@code false}
     * by default means the start will not create one. A restart that stops through the convenience
     * overload therefore has a path on which it permanently disables the server it meant to restart.
     * {@code BbjServerService} opts out explicitly; if any of these defaults ever change, that opt-out
     * needs re-auditing, which is what this canary is for.
     */
    @Test
    void theStopAndStartOptionDefaultsTheRestartPathDependsOnAreUnchanged() {
        assertTrue(LanguageServerManager.StopOptions.DEFAULT.isWillDisable(),
            "StopOptions.DEFAULT no longer disables the server definition -- re-audit whether "
                + "BbjServerService still needs its explicit setWillDisable(false) opt-out");
        assertFalse(new LanguageServerManager.StopOptions().setWillDisable(false).isWillDisable(),
            "setWillDisable(false) no longer opts out of disabling the server definition");

        assertTrue(LanguageServerManager.StartOptions.DEFAULT.isWillEnable(),
            "StartOptions.DEFAULT no longer tolerates a disabled definition -- a restart would now "
                + "throw rather than silently do nothing");
        assertTrue(LanguageServerManager.StartOptions.DEFAULT.isForceRestart(),
            "StartOptions.DEFAULT no longer forces a restart of an already-registered wrapper");
        assertFalse(new LanguageServerManager.StartOptions().setForceRestart(false).isForceRestart(),
            "StartOptions.setForceRestart(false) no longer clears the flag -- resolving the composer "
                + "server proxy would restart a healthy server again");
        assertFalse(LanguageServerManager.StartOptions.DEFAULT.isForceStart(),
            "StartOptions.DEFAULT now force-starts -- a restart would create a wrapper even with no "
                + "matching file open, which changes when the server is allowed to run");
    }

    @Test
    void theClientMembersThisPluginOverridesStillExist() throws NoSuchMethodException {
        // createSettings and handleServerStatusChanged are declared on the superclass, and this
        // plugin overrides both, so a superclass-level lookup is the one this canary must pin.
        Method createSettings = LanguageClientImpl.class.getDeclaredMethod("createSettings");
        assertEquals(Object.class, createSettings.getReturnType());

        Method handleServerStatusChanged = LanguageClientImpl.class.getMethod(
            "handleServerStatusChanged", ServerStatus.class);
        assertEquals(void.class, handleServerStatusChanged.getReturnType());

        assertDoesNotThrow(() -> LanguageClientImpl.class.getConstructor(
            com.intellij.openapi.project.Project.class));
    }

    @Test
    void theConnectionProviderMembersThisPluginUsesStillExist() throws NoSuchMethodException {
        Method setCommandLine = OSProcessStreamConnectionProvider.class.getMethod(
            "setCommandLine", com.intellij.execution.configurations.GeneralCommandLine.class);
        assertEquals(void.class, setCommandLine.getReturnType());

        assertTrue(StreamConnectionProvider.class.isAssignableFrom(OSProcessStreamConnectionProvider.class));
    }

    /**
     * Pins every vendor member the unexpected-stop hook depends on: the registration method and
     * {@code stop()} itself (both public, overridable), the pid and liveness accessors, the
     * protected process-handler accessor, the package-private stopped flag LSP4IJ's own process
     * listener reads (documented here, never called from this plugin's own package), the platform's
     * exit-code accessor, and the vendor listener method that runs the registered handlers.
     */
    @Test
    void theUnexpectedStopMembersThisPluginHooksStillExist() throws Exception {
        Method addHandler = OSProcessStreamConnectionProvider.class.getMethod(
            "addUnexpectedServerStopHandler", Runnable.class);
        assertEquals(void.class, addHandler.getReturnType(),
            "addUnexpectedServerStopHandler(Runnable) no longer returns void");
        assertTrue(Modifier.isPublic(addHandler.getModifiers()),
            "addUnexpectedServerStopHandler must stay public -- this plugin overrides it");
        assertFalse(Modifier.isFinal(addHandler.getModifiers()),
            "addUnexpectedServerStopHandler must stay overridable");

        Method stop = OSProcessStreamConnectionProvider.class.getMethod("stop");
        assertEquals(void.class, stop.getReturnType(), "stop() no longer returns void");
        assertTrue(Modifier.isPublic(stop.getModifiers()), "stop() must stay public -- this plugin overrides it");
        assertFalse(Modifier.isFinal(stop.getModifiers()), "stop() must stay overridable");

        Method getPid = OSProcessStreamConnectionProvider.class.getMethod("getPid");
        assertEquals(Long.class, getPid.getReturnType(), "getPid() no longer returns Long");
        assertTrue(Modifier.isPublic(getPid.getModifiers()), "getPid() must stay public");

        Method isAlive = OSProcessStreamConnectionProvider.class.getMethod("isAlive");
        assertEquals(boolean.class, isAlive.getReturnType(), "isAlive() no longer returns boolean");
        assertTrue(Modifier.isPublic(isAlive.getModifiers()), "isAlive() must stay public");

        Method getProcessHandler = OSProcessStreamConnectionProvider.class.getDeclaredMethod("getProcessHandler");
        assertEquals(com.intellij.execution.process.OSProcessHandler.class, getProcessHandler.getReturnType(),
            "getProcessHandler() no longer returns OSProcessHandler");
        assertTrue(Modifier.isProtected(getProcessHandler.getModifiers()),
            "getProcessHandler() must stay protected -- this plugin's subclass calls it");

        // Package-private: documented here so a signature change is noticed, but this plugin's own
        // package (com.basis.bbj.intellij.lsp) can never call it directly -- only LSP4IJ's own
        // process listener, in a different package, may.
        Method isStopped = OSProcessStreamConnectionProvider.class.getDeclaredMethod("isStopped");
        assertEquals(boolean.class, isStopped.getReturnType(), "isStopped() no longer returns boolean");
        int isStoppedModifiers = isStopped.getModifiers();
        assertFalse(Modifier.isPublic(isStoppedModifiers) || Modifier.isProtected(isStoppedModifiers)
                || Modifier.isPrivate(isStoppedModifiers),
            "isStopped() must stay package-private -- this plugin must never call it directly");

        Method getExitCode = com.intellij.execution.process.ProcessHandler.class.getMethod("getExitCode");
        assertEquals(Integer.class, getExitCode.getReturnType(), "ProcessHandler.getExitCode() no longer returns Integer");

        Class<?> lspProcessListener = Class.forName("com.redhat.devtools.lsp4ij.server.LSPProcessListener");
        Method processTerminated = lspProcessListener.getDeclaredMethod(
            "processTerminated", com.intellij.execution.process.ProcessEvent.class);
        assertEquals(void.class, processTerminated.getReturnType(),
            "LSPProcessListener.processTerminated(ProcessEvent) no longer returns void -- this is "
                + "the method that runs every registered unexpected-stop handler");
    }

    /**
     * Pins the two vendor members the status-feed override depends on: this hook is the status
     * feed for display and logging, not crash detection.
     */
    @Test
    void theClientFeaturesStatusMembersThisPluginOverridesStillExist() throws NoSuchMethodException {
        Method handleServerStatusChanged = LSPClientFeatures.class.getMethod(
            "handleServerStatusChanged", ServerStatus.class);
        assertEquals(void.class, handleServerStatusChanged.getReturnType(),
            "LSPClientFeatures.handleServerStatusChanged(ServerStatus) no longer returns void -- "
                + "this plugin's status-feed override depends on this exact signature");
        assertFalse(Modifier.isFinal(handleServerStatusChanged.getModifiers()),
            "handleServerStatusChanged must stay overridable");

        // getProject() is the only route back to the Project from inside the override, since
        // createClientFeatures() itself receives no Project parameter.
        Method getProject = LSPClientFeatures.class.getMethod("getProject");
        assertEquals(com.intellij.openapi.project.Project.class, getProject.getReturnType(),
            "LSPClientFeatures.getProject() no longer returns Project -- the status-feed override "
                + "can no longer resolve the project it must feed BbjServerService with");
    }

    @Test
    void theFactoryInterfaceMembersThisPluginImplementsStillExist() throws NoSuchMethodException {
        Method createConnectionProvider = LanguageServerFactory.class.getMethod(
            "createConnectionProvider", com.intellij.openapi.project.Project.class);
        assertEquals(StreamConnectionProvider.class, createConnectionProvider.getReturnType());

        Method createLanguageClient = LanguageServerFactory.class.getMethod(
            "createLanguageClient", com.intellij.openapi.project.Project.class);
        assertEquals(LanguageClientImpl.class, createLanguageClient.getReturnType());

        Method getServerInterface = LanguageServerFactory.class.getMethod("getServerInterface");
        assertEquals(Class.class, getServerInterface.getReturnType());

        Method createClientFeatures = LanguageServerFactory.class.getMethod("createClientFeatures");
        assertEquals(LSPClientFeatures.class, createClientFeatures.getReturnType());
    }
}
