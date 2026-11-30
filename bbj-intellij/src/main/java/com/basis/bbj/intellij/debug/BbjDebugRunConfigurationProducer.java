package com.basis.bbj.intellij.debug;

import com.basis.bbj.intellij.BbjFileType;
import com.intellij.execution.actions.ConfigurationContext;
import com.intellij.execution.actions.LazyRunConfigurationProducer;
import com.intellij.execution.configurations.ConfigurationFactory;
import com.intellij.openapi.util.Ref;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.psi.PsiElement;
import com.intellij.psi.PsiFile;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

/**
 * Makes a BBj Debug configuration from a BBj file in context (editor or Project view context
 * menu: "Debug 'orders.bbj'"), and recognises the existing one for that file.
 */
public class BbjDebugRunConfigurationProducer extends LazyRunConfigurationProducer<BbjDebugRunConfiguration> {

    @Override
    public @NotNull ConfigurationFactory getConfigurationFactory() {
        return BbjDebugConfigurationType.getInstance().getFactory();
    }

    @Override
    protected boolean setupConfigurationFromContext(@NotNull BbjDebugRunConfiguration configuration,
                                                    @NotNull ConfigurationContext context,
                                                    @NotNull Ref<PsiElement> sourceElement) {
        VirtualFile file = bbjFile(context);
        if (file == null) {
            return false;
        }
        configuration.getOptions().setProgram(file.getPath());
        configuration.setName(file.getName());
        return true;
    }

    @Override
    public boolean isConfigurationFromContext(@NotNull BbjDebugRunConfiguration configuration,
                                              @NotNull ConfigurationContext context) {
        VirtualFile file = bbjFile(context);
        return file != null && BbjDebugLaunch.isSameProgram(file.getPath(), configuration.getOptions().getProgram());
    }

    private static @Nullable VirtualFile bbjFile(@NotNull ConfigurationContext context) {
        PsiElement element = context.getPsiLocation();
        PsiFile psiFile = element == null ? null : element.getContainingFile();
        VirtualFile file = psiFile == null ? null : psiFile.getVirtualFile();
        return file != null && file.getFileType() == BbjFileType.INSTANCE ? file : null;
    }
}
