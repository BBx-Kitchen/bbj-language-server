package com.basis.bbj.intellij.debug;

import com.basis.bbj.intellij.BbjIcons;
import com.intellij.execution.configurations.ConfigurationFactory;
import com.intellij.execution.configurations.ConfigurationTypeBase;
import com.intellij.execution.configurations.ConfigurationTypeUtil;
import com.intellij.execution.configurations.RunConfiguration;
import com.intellij.openapi.components.BaseState;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.util.NotNullLazyValue;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

/** The "BBj Debug" run configuration type. Its id is persisted in run configurations: keep it. */
public final class BbjDebugConfigurationType extends ConfigurationTypeBase {

    public static final String ID = "BbjDebugConfiguration";

    public BbjDebugConfigurationType() {
        super(ID, "BBj Debug", "Debug a BBj program through the DAP server in BBjServices",
            NotNullLazyValue.createValue(() -> BbjIcons.FILE));
        addFactory(new Factory(this));
    }

    public static @NotNull BbjDebugConfigurationType getInstance() {
        return ConfigurationTypeUtil.findConfigurationType(BbjDebugConfigurationType.class);
    }

    public @NotNull ConfigurationFactory getFactory() {
        return getConfigurationFactories()[0];
    }

    static final class Factory extends ConfigurationFactory {

        Factory(@NotNull BbjDebugConfigurationType type) {
            super(type);
        }

        @Override
        public @NotNull String getId() {
            return ID;
        }

        @Override
        public @NotNull RunConfiguration createTemplateConfiguration(@NotNull Project project) {
            return new BbjDebugRunConfiguration(project, this, "BBj Debug");
        }

        @Override
        public @Nullable Class<? extends BaseState> getOptionsClass() {
            return BbjDebugRunConfigurationOptions.class;
        }
    }
}
