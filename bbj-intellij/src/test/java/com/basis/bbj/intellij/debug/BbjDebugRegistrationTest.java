package com.basis.bbj.intellij.debug;

import com.intellij.execution.executors.DefaultDebugExecutor;
import com.intellij.execution.executors.DefaultRunExecutor;
import org.junit.jupiter.api.Test;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import javax.xml.parsers.DocumentBuilderFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

/**
 * The plugin.xml wiring of the debugger: the debugAdapterServer id the run configuration looks up
 * by {@link BbjDebugAdapterDescriptorFactory#SERVER_ID}, the action, and the configuration type.
 * A mismatch fails only at run time otherwise (no server found, no menu entry).
 */
class BbjDebugRegistrationTest {

    private static final Path PLUGIN_XML = Paths.get(
            "src", "main", "resources", "META-INF", "plugin.xml").toAbsolutePath();

    private static Document readPluginXml() {
        if (!Files.exists(PLUGIN_XML)) {
            fail("plugin.xml not found at " + PLUGIN_XML);
        }
        try {
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
            factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
            factory.setXIncludeAware(false);
            factory.setExpandEntityReferences(false);
            return factory.newDocumentBuilder().parse(PLUGIN_XML.toFile());
        } catch (Exception e) {
            throw new RuntimeException("Failed to read " + PLUGIN_XML, e);
        }
    }

    private static List<Element> elements(Document document, String tagName) {
        NodeList nodes = document.getElementsByTagName(tagName);
        List<Element> elements = new ArrayList<>();
        for (int i = 0; i < nodes.getLength(); i++) {
            if (nodes.item(i) instanceof Element e) {
                elements.add(e);
            }
        }
        return elements;
    }

    @Test
    void theDebugAdapterServerIdIsTheOneTheConfigurationLooksUp() {
        List<Element> servers = elements(readPluginXml(), "debugAdapterServer");
        assertEquals(1, servers.size(), "exactly one debugAdapterServer");
        assertEquals(BbjDebugAdapterDescriptorFactory.SERVER_ID, servers.get(0).getAttribute("id"));
        assertEquals(BbjDebugAdapterDescriptorFactory.class.getName(), servers.get(0).getAttribute("factoryClass"));
    }

    @Test
    void theDebugActionIsRegisteredWithoutADefaultShortcut() {
        Element action = elements(readPluginXml(), "action").stream()
                .filter(e -> "bbj.debug".equals(e.getAttribute("id")))
                .findFirst()
                .orElse(null);
        assertTrue(action != null, "no action with id=\"bbj.debug\"");
        assertEquals(BbjDebugAction.class.getName(), action.getAttribute("class"));
        // Deliberately none: every candidate collided with a bundled binding (plugin.xml comment).
        assertEquals(0, action.getElementsByTagName("keyboard-shortcut").getLength(),
                "bbj.debug has deliberately no default shortcut");
    }

    @Test
    void theConfigurationTypeAndProducerAreRegistered() {
        Document document = readPluginXml();
        assertTrue(elements(document, "configurationType").stream()
                .anyMatch(e -> BbjDebugConfigurationType.class.getName().equals(e.getAttribute("implementation"))),
                "no configurationType for BbjDebugConfigurationType");
        assertTrue(elements(document, "runConfigurationProducer").stream()
                .anyMatch(e -> BbjDebugRunConfigurationProducer.class.getName().equals(e.getAttribute("implementation"))),
                "no runConfigurationProducer for BbjDebugRunConfigurationProducer");
    }

    @Test
    void theFactoryRunsOnlyForDebug() {
        BbjDebugAdapterDescriptorFactory factory = new BbjDebugAdapterDescriptorFactory();
        assertFalse(factory.canRun(DefaultRunExecutor.EXECUTOR_ID));
        assertTrue(factory.canRun(DefaultDebugExecutor.EXECUTOR_ID));
    }
}
