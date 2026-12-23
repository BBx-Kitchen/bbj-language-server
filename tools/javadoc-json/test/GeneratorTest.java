import java.nio.file.*;
import java.util.*;
import java.util.regex.*;

/**
 * Checks the generator on the small source tree in fixture/ (bug 35686): what BBj code can call
 * is written (public, protected; interface members), what it cannot is not (private,
 * package-private methods, non-public types), and a class lists the methods it inherits with
 * the base class's description, also from a non-public base class. Run with test.sh.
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
        check(methods(classes.get("Base")).equals(List.of("isDestroyed", "onEvent")),
            "Base: public and protected, no package-private or private, got " + methods(classes.get("Base")));
        check(methods(classes.get("Button")).equals(List.of("click", "isDestroyed", "onEvent")),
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

    static String docu(String cls, String method) {
        if (cls == null) return null;
        Matcher m = Pattern.compile("\\{\"name\":\"" + method + "\",\"docu\":\"((?:\\\\.|[^\"\\\\])*)\",\"params\"").matcher(cls);
        return m.find() ? m.group(1) : null;
    }
}
