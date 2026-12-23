import java.nio.file.*;
import java.util.*;
import java.util.regex.*;

/**
 * Checks the generator on the small source tree in fixture/ (bug 35686): what BBj code can call
 * is written (public, protected; interface members), what it cannot is not (private,
 * package-private methods, non-public types), and a class lists the methods it inherits with
 * the base class's description, also from a non-public base class. Fields follow the same rules
 * and are inherited (interface constants too); constructors are written, not inherited.
 * Run with test.sh.
 */
public class GeneratorTest {
    static int failures = 0;

    public static void main(String[] args) throws Exception {
        Path out = Files.createTempDirectory("javadoc-json-test");
        JavadocJson.main(new String[] { "--prefix", "p", "--out", out.toString(), args[0] });
        String json = Files.readString(out.resolve("p.json"));
        Map<String, String> classes = classes(json);

        check(classes.keySet().equals(Set.of("Api", "Base", "Button", "Shown")),
            "public types only, got " + classes.keySet());
        check(methods(classes.get("Base")).equals(List.of("isDestroyed", "onEvent", "run")),
            "Base: public and protected, no package-private or private, got " + methods(classes.get("Base")));
        check(methods(classes.get("Button")).equals(List.of("click", "run", "isDestroyed", "onEvent")),
            "Button: own and inherited methods, got " + methods(classes.get("Button")));
        check(docu(classes.get("Button"), "isDestroyed").equals("Returns whether it is destroyed."),
            "Button.isDestroyed: Base's description");
        check(methods(classes.get("Shown")).equals(List.of("help")),
            "Shown: public method inherited from a package-private class, got " + methods(classes.get("Shown")));
        check(docu(classes.get("Button"), "click").equals(
                "Clicks the button.\\n\\nParameter times: how often\\n\\nReturns: true if it was clicked"
                + "\\n\\nThrows IllegalStateException: if it is destroyed"),
            "Button.click: block tags as plain text, got " + docu(classes.get("Button"), "click"));
        check(docu(classes.get("Api"), "run").equals("Deprecated: use start\\n\\nRuns it."),
            "Api.run: interface member, Deprecated first");

        check(fields(classes.get("Api")).equals(List.of("MODE")), "Api: interface constant, got " + fields(classes.get("Api")));
        check(fields(classes.get("Base")).equals(List.of("LIMIT", "count", "MODE")),
            "Base: public and protected fields, inherited constant, no package-private, got " + fields(classes.get("Base")));
        check(fields(classes.get("Button")).equals(List.of("LIMIT", "count", "MODE")),
            "Button: inherited fields, got " + fields(classes.get("Button")));
        check(classes.get("Button").contains("{\"name\":\"MODE\",\"docu\":\"An interface constant, like BBjThinClient.USER_PROPERTIES_COOKIES.\"}"),
            "Button.MODE: Api's description");
        check(section(classes.get("Base"), "constructors").equals("[{\"name\":\"Base\",\"docu\":\"Protected constructor, for subclasses.\",\"params\":[]}]"),
            "Base: protected constructor only, got " + section(classes.get("Base"), "constructors"));
        check(section(classes.get("Button"), "constructors").equals(
                "[{\"name\":\"Button\",\"docu\":\"Creates a button.\\n\\nParameter title\",\"params\":[{\"name\":\"title\",\"type\":\"String\"}]}]"),
            "Button: own constructor, not Base's; bare @param kept, got " + section(classes.get("Button"), "constructors"));

        check(JavadocJson.losses(out, Map.of("p", json), Set.of("p", "q")).isEmpty(),
            "losses: same files, and a listed package that never had a file");
        check(JavadocJson.losses(out, Map.of(), Set.of("p")).equals(List.of("p: no longer generated")),
            "losses: package gone");
        String bare = json.replaceAll("\"docu\":\"(?:\\\\.|[^\"\\\\])*\"", "\"docu\":\"\"");
        check(JavadocJson.losses(out, Map.of("p", bare), null).size() == 1, "losses: descriptions gone");
        check(JavadocJson.descriptions(bare) == 0 && JavadocJson.descriptions(json) > 10, "descriptions: counts only entries with text");

        if (failures > 0) {
            System.err.println(failures + " check(s) failed");
            System.exit(1);
        }
        System.out.println("GeneratorTest: all checks passed");
    }

    static void check(boolean ok, String what) {
        if (!ok) { failures++; System.err.println("FAIL: " + what); }
    }

    /** Class name to its JSON text; the generator writes one class object after the other. */
    static Map<String, String> classes(String json) {
        String body = json.substring(json.indexOf("\"classes\":[") + 11);
        // A class object is the only object whose docu is followed by "fields".
        Matcher m = Pattern.compile("\\{\"name\":\"(\\w+)\",\"docu\":\"(?:\\\\.|[^\"\\\\])*\",\"fields\"").matcher(body);
        List<Integer> starts = new ArrayList<>();
        List<String> names = new ArrayList<>();
        while (m.find()) { starts.add(m.start()); names.add(m.group(1)); }
        Map<String, String> r = new TreeMap<>();
        for (int i = 0; i < names.size(); i++) {
            int end = i + 1 < names.size() ? starts.get(i + 1) : body.length();
            r.put(names.get(i), body.substring(starts.get(i), end));
        }
        return r;
    }

    static List<String> methods(String cls) {
        List<String> r = new ArrayList<>();
        if (cls == null) return r;
        Matcher m = Pattern.compile("\\{\"name\":\"(\\w+)\",\"docu\":\"(?:\\\\.|[^\"\\\\])*\",\"params\"")
            .matcher(cls.substring(cls.indexOf("\"methods\":[")));
        while (m.find()) r.add(m.group(1));
        return r;
    }

    static List<String> fields(String cls) {
        List<String> r = new ArrayList<>();
        if (cls == null) return r;
        Matcher m = Pattern.compile("\\{\"name\":\"(\\w+)\",\"docu\":\"(?:\\\\.|[^\"\\\\])*\"\\}").matcher(section(cls, "fields"));
        while (m.find()) r.add(m.group(1));
        return r;
    }

    /** The JSON array text of one member list: fields, constructors (both come before methods). */
    static String section(String cls, String key) {
        int from = cls.indexOf("\"" + key + "\":") + key.length() + 3;
        String next = key.equals("fields") ? ",\"constructors\":" : ",\"methods\":";
        return cls.substring(from, cls.indexOf(next, from));
    }

    static String docu(String cls, String method) {
        if (cls == null) return null;
        Matcher m = Pattern.compile("\\{\"name\":\"" + method + "\",\"docu\":\"((?:\\\\.|[^\"\\\\])*)\",\"params\"").matcher(cls);
        return m.find() ? m.group(1) : null;
    }
}
