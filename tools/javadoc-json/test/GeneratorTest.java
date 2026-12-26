import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.regex.*;

/**
 * Checks the generator on the small source tree in fixture/ (bug 35686): what BBj code can call
 * is written (public, protected; interface members), what it cannot is not (private,
 * package-private methods, non-public types), and a class lists the methods it inherits with
 * the base class's description, also from a non-public base class. Fields follow the same rules
 * and are inherited (interface constants too); constructors are written, not inherited.
 * The other checks make their own small source trees in a temporary folder.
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

        check(JavadocJson.losses(out, Map.of("p", json), Set.of("p"), Set.of()).isEmpty(), "losses: same files");
        check(JavadocJson.losses(out, Map.of(), Set.of("p"), Set.of()).size() == 1, "losses: package gone");
        String bare = json.replaceAll("\"docu\":\"(?:\\\\.|[^\"\\\\])*\"", "\"docu\":\"\"");
        check(JavadocJson.losses(out, Map.of("p", bare), null, Set.of()).size() == 1, "losses: descriptions gone");
        check(JavadocJson.descriptions(bare) == 0 && JavadocJson.descriptions(json) > 10, "descriptions: counts only entries with text");

        incompleteSources();
        writing();
        inheritedDescriptions();
        pages();

        check(JavadocJson.descriptions("\"docu\":\"{@inheritDoc}\",\"docu\":\"x\"") == 1, "descriptions: a literal inheritDoc of older files is no text");

        if (failures > 0) {
            System.err.println(failures + " check(s) failed");
            System.exit(1);
        }
        System.out.println("GeneratorTest: all checks passed");
    }

    /** A class or package that disappears and a source file that does not parse are refused. */
    static void incompleteSources() throws Exception {
        String a = "package q; /** The A. */ public class A { /** Runs. */ public void run() {} }";
        String b = "package q; /** The B. */ public class B {\n /** Stops. */ public void stop() {}\n /** Waits. */ public void await() {}\n}";
        String plain = "package q; public class Plain { public void x() {} }";
        Path src = tree("src/q/A.java", a, "src/q/B.java", b, "src/q/Plain.java", plain, "packages.txt", "q\n");
        for (int i = 0; i < 30; i++) write(src.resolve("src/q/C" + i + ".java"), a.replace("class A", "class C" + i));
        Path out = src.resolve("out");
        check(generate(src).status == 0, "complete sources: written");
        String before = Files.readString(out.resolve("q.json"));

        Files.delete(src.resolve("src/q/B.java"));
        write(src.resolve("src/q/Plain.java"), "package q; public class Plain { public B x() { return null; } }");
        Run r = generate(src);
        check(r.status == 1 && r.err.contains("missing: B") && r.err.contains("ALLOW_LOSS=1"), "a described class that others use disappears: refused, got " + r);
        check(Files.readString(out.resolve("q.json")).equals(before), "refused: nothing written");
        write(src.resolve("src/q/Plain.java"), plain);
        write(src.resolve("src/other/User.java"), "package other; import q.B; public class User { B b; }");
        r = generate(src);
        check(r.status == 1 && r.err.contains("missing: B"), "a described class that another package imports disappears: refused, got " + r);
        check(generate(src, "--allow-loss").status == 0, "a described class disappears, --allow-loss: written");

        // The branch job compares with the trunk files: trunk may have classes the branch does not.
        Files.writeString(out.resolve("q.json"), before);
        Files.delete(src.resolve("src/other/User.java"));
        write(src.resolve("src/q/Plain.java"), "package q; import other.B; /* B */ public class Plain { /** {@link B} */ public void x(B b) {} }");
        r = generate(src);
        check(r.status == 0 && r.err.contains("not in these sources: B") && !Files.readString(out.resolve("q.json")).contains("The B."),
            "a described class that nothing uses is not there: written, with a note, got " + r);

        Files.delete(src.resolve("src/q/Plain.java"));
        check(generate(src).status == 0, "a class without any description disappears: written");

        write(src.resolve("src/q/B.java"), b.substring(0, b.indexOf("await")));
        r = generate(src);
        check(r.status == 1 && r.err.contains("B.java:3") && r.err.contains("ALLOW_LOSS=1"), "a source file cut in half: refused, got " + r);
        write(src.resolve("src/q/B.java"), "/* only half a licence");
        r = generate(src);
        check(r.status == 1 && r.err.contains("B.java:1"), "a source file cut before its package line: refused, got " + r);
        check(generate(src, "--allow-loss").status == 0, "a source file cut in half, --allow-loss: written");
        Files.delete(src.resolve("src/q/B.java"));

        write(src.resolve("src/other/Bad.java"), "package other; public class Bad {");
        check(generate(src).status == 0, "a broken file of a package that is not generated: written");
        Files.write(src.resolve("src/q/Latin.java"),
            "package q; /** Gr\u00fc\u00dfe. */ public class Latin {}".getBytes(StandardCharsets.ISO_8859_1));
        check(generate(src).status == 0, "a comment that is not UTF-8 still parses: written");

        write(src.resolve("packages.txt"), "q\nr\n");
        Path empty = src.resolve("empty");
        r = generateTo(src, empty);
        check(r.status == 1 && r.err.contains("r: ") && !Files.exists(empty.resolve("q.json")),
            "a listed package without classes, empty output folder: refused, got " + r);
        write(src.resolve("packages.txt"), "# none\n");
        check(generate(src).status == 1, "an empty package list: refused");

        write(src.resolve("packages.txt"), "q\n");
        Files.createDirectories(src.resolve("docs"));
        r = generate(src, "--flare", src.resolve("docs").toString());
        check(r.status == 1 && r.err.contains("docs"), "a documentation folder without pages: refused, got " + r);
    }

    /** All files are replaced or none; files of packages no longer listed are removed. */
    static void writing() throws Exception {
        Path src = tree("src/q/A.java", "package q; /** Old. */ public class A {}",
            "src/q/sub/B.java", "package q.sub; /** Old. */ public class B {}", "packages.txt", "q\nq.sub\n");
        Path out = src.resolve("out");
        generate(src);
        write(src.resolve("src/q/A.java"), "package q; /** New. */ public class A {}");
        write(src.resolve("src/q/sub/B.java"), "package q.sub; /** New. */ public class B {}");
        out.resolve("q.sub.json").toFile().setWritable(false);
        try { generate(src); } catch (IOException e) { /* both files must still be old */ }
        check(Files.readString(out.resolve("q.json")).contains("New.") == Files.readString(out.resolve("q.sub.json")).contains("New."),
            "a file that cannot be written: old and new files are not mixed");
        out.resolve("q.sub.json").toFile().setWritable(true);

        generate(src);
        write(src.resolve("src/q/A.java"), "package q; /** Newer. */ public class A {}");
        out.resolve("q.json").toFile().setExecutable(true);
        Files.createDirectory(out.resolve("q.sub.json.tmp"));
        boolean failed = false;
        try { generate(src); } catch (IOException e) { failed = true; }
        check(failed && !Files.readString(out.resolve("q.json")).contains("Newer."), "writing fails half way: nothing replaced");
        check(names(out).equals(List.of("q.json", "q.sub.json")), "writing fails: no temporary files left, got " + names(out));
        generate(src);
        check(Files.isExecutable(out.resolve("q.json")), "a replaced file keeps its mode");

        write(src.resolve("packages.txt"), "q\n");
        String empty = "{\"name\":\"q.none\",\"version\":\"q.none\",\"docu\":\"BBjAPI Class Hierarchy\",\"classes\":[]}";
        write(out.resolve("q.none.json"), empty);
        write(out.resolve("q.hand.json"), "{ \"name\": \"q.hand\", \"classes\": [ { \"name\": \"X\" } ] }");
        write(out.resolve("java.util.json"), Files.readString(out.resolve("q.sub.json")).replace("q.sub", "java.util"));
        write(out.resolve("genjdoc.bbj"), "rem");
        Run r = generate(src);
        check(r.status == 0 && r.err.contains("q.sub.json"), "a package no longer listed: reported, got " + r);
        String whole = Files.readString(out.resolve("q.json"));
        for (int cut : List.of(whole.length() / 2, whole.indexOf("Newer.") + 3, whole.indexOf("\"docu\":\"Newer") + 8)) {
            write(out.resolve("q.json"), whole.substring(0, cut));
            boolean written;
            try { written = generate(src).status == 0; } catch (RuntimeException e) { written = false; }
            check(written && Files.readString(out.resolve("q.json")).equals(whole), "a cut-off old file is replaced");
        }
        check(names(out).equals(List.of("genjdoc.bbj", "java.util.json", "q.hand.json", "q.json", "q.none.json")),
            "only the generator's own file of a package no longer listed is removed, got " + names(out));
    }

    /** {@inheritDoc} takes the description of the nearest supertype that has one, or nothing. */
    static void inheritedDescriptions() throws Exception {
        Path src = tree(
            "src/q/Top.java", "package q; public interface Top { /** Sets it.\n * @param s the text */ void set(String s); /** Gets it. */ String get(); }",
            "src/q/Mid.java", "package q; public abstract class Mid implements Top { /** {@inheritDoc} */ public void set(String s) {} }",
            "src/q/Low.java", "package q; /** {@inheritDoc} */ public class Low extends Mid { /** {@inheritDoc} */ public void set(String s) {}"
                + " /** First. {@inheritDoc}\n * @return {@inheritDoc} */ public String get() { return null; } /** {@inheritDoc} */ public String toString() { return null; } }",
            "src/q/Sub.java", "package q; public abstract class Sub extends Mid {}",
            "packages.txt", "q\n");
        generate(src);
        String json = Files.readString(src.resolve("out/q.json"));
        Map<String, String> c = classes(json);
        String set = "Sets it.\\n\\nParameter s: the text";
        check(!json.contains("inheritDoc") && !json.contains("\uE000"), "no literal inheritDoc");
        check(set.equals(docu(c.get("Mid"), "set")), "Mid.set: Top's description, got " + docu(c.get("Mid"), "set"));
        check(set.equals(docu(c.get("Low"), "set")), "Low.set: through Mid, got " + docu(c.get("Low"), "set"));
        check(set.equals(docu(c.get("Sub"), "set")), "Sub.set: inherited from Mid, got " + docu(c.get("Sub"), "set"));
        check("First. Gets it.".equals(docu(c.get("Low"), "get")), "Low.get: inside own text, got " + docu(c.get("Low"), "get"));
        check("".equals(docu(c.get("Low"), "toString")), "Low.toString: no supertype has it, got " + docu(c.get("Low"), "toString"));
    }

    /** Which documentation page describes a method. */
    static void pages() throws Exception {
        Path src = tree(
            "src/q/Base.java", "package q; public class Base { public static final int OTHER = 1; /** Drags all. */ public void drag() {} public void drop() {} /** Base source. */ public void addItem() {} public void other() {} public String getTitle() { return null; } }",
            "src/q/Mdi.java", "package q; public class Mdi extends Base { public void drag(int column) {} public void drop(int column) {} }",
            "src/q/Inner.java", "package q; public class Inner extends Mdi {}",
            "src/q/DeselectedEvent.java", "package q; public class DeselectedEvent { public String getTitle() { return null; } }",
            "src/q/SelectedEvent.java", "package q; public class SelectedEvent { public String getTitle() { return null; } }",
            "docs/Content/base_additem.htm", page("Base::additem", "Base page."),
            "docs/Content/base_other.htm", page("Base::other", "Base other."),
            "docs/Content/mdi_additem.htm", page("Mdi::addItem", "Mdi page."),
            "docs/Content/mdi_drag.htm", page("Mdi::drag", "Drags a column."),
            "docs/Content/mdi_drop.htm", page("Mdi::drop", "Drops a column."),
            "docs/Content/DeselectedEvent_getTitle.htm", page("SelectedEvent::getTitle", "Title of the deselected tab."),
            "docs/Content/SelectedEvent_getTitle.htm", page("SelectedEvent::getTitle", "Title of the selected tab."),
            "docs/Content/interface_mdi_other.htm", page("Interface Mdi::other", "Mdi other."),
            "packages.txt", "q\n");
        Locale locale = Locale.getDefault();
        for (Locale l : List.of(locale, Locale.forLanguageTag("tr"))) {
            Locale.setDefault(l);
            try { generate(src, "--flare", src.resolve("docs").toString()); }
            finally { Locale.setDefault(locale); }
            Map<String, String> c = classes(Files.readString(src.resolve("out/q.json")));
            check(docu(c.get("Base"), "addItem").startsWith("Base page."), l + " Base.addItem: own page, got " + docu(c.get("Base"), "addItem"));
            check(docu(c.get("Mdi"), "addItem").startsWith("Mdi page."), l + " Mdi.addItem: its own page wins over the inherited text, got " + docu(c.get("Mdi"), "addItem"));
            check(docu(c.get("Mdi"), "other").startsWith("Mdi other."), l + " Mdi.other: page of an interface, got " + docu(c.get("Mdi"), "other"));
            check(docu(c.get("Inner"), "addItem").startsWith("Mdi page."), l + " Inner.addItem: the page of the nearest supertype, got " + docu(c.get("Inner"), "addItem"));
            check(c.get("Base").contains("{\"name\":\"OTHER\",\"docu\":\"\"}"), l + " Base.OTHER: a constant does not get the page of the method other()");
            check(docus(c.get("Mdi"), "drag").equals(List.of("Drags a column.", "Drags all.")),
                l + " Mdi.drag: the page describes Mdi's own overload, the inherited one keeps its text, got " + docus(c.get("Mdi"), "drag"));
            check(docus(c.get("Mdi"), "drop").equals(List.of("Drops a column.", "Drops a column.")),
                l + " Mdi.drop: an inherited overload without text gets the page, got " + docus(c.get("Mdi"), "drop"));
            check(docu(c.get("SelectedEvent"), "getTitle").startsWith("Title of the selected tab."),
                l + " SelectedEvent.getTitle: the page whose file name matches, got " + docu(c.get("SelectedEvent"), "getTitle"));
            check(docu(c.get("DeselectedEvent"), "getTitle").startsWith("Title of the deselected tab."),
                l + " DeselectedEvent.getTitle: by file name, got " + docu(c.get("DeselectedEvent"), "getTitle"));
        }
    }

    static String page(String title, String description) {
        return "<html><body><h1>" + title + "</h1><h2>Description</h2><p>" + description + "</p></body></html>";
    }

    record Run(int status, String err) {}

    /** Runs the generator on dir/src with dir/packages.txt into dir/out. */
    static Run generate(Path dir, String... more) throws Exception {
        return generateTo(dir, dir.resolve("out"), more);
    }

    static Run generateTo(Path dir, Path out, String... more) throws Exception {
        List<String> args = new ArrayList<>(List.of("--prefix", "q", "--packages", dir.resolve("packages.txt").toString(), "--out", out.toString()));
        args.addAll(List.of(more));
        args.add(dir.resolve("src").toString());
        PrintStream err = System.err;
        ByteArrayOutputStream text = new ByteArrayOutputStream();
        System.setErr(new PrintStream(text, true));
        try { return new Run(JavadocJson.run(args.toArray(new String[0])), text.toString()); }
        finally { System.setErr(err); }
    }

    /** A temporary folder with these files: name, text, name, text... */
    static Path tree(String... files) throws IOException {
        Path dir = Files.createTempDirectory("javadoc-json-test");
        for (int i = 0; i < files.length; i += 2) write(dir.resolve(files[i]), files[i + 1]);
        return dir;
    }

    static void write(Path f, String text) throws IOException {
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    static List<String> names(Path dir) throws IOException {
        try (var s = Files.list(dir)) { return s.map(p -> p.getFileName().toString()).sorted().toList(); }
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

    /** The descriptions of all overloads, without the link. */
    static List<String> docus(String cls, String method) {
        Matcher m = Pattern.compile("\\{\"name\":\"" + method + "\",\"docu\":\"((?:\\\\.|[^\"\\\\])*)\",\"params\"").matcher(cls);
        List<String> r = new ArrayList<>();
        while (m.find()) r.add(m.group(1).replaceFirst("\\\\n\\\\n\\[Docs\\].*", ""));
        return r;
    }

    static String docu(String cls, String method) {
        if (cls == null) return null;
        Matcher m = Pattern.compile("\\{\"name\":\"" + method + "\",\"docu\":\"((?:\\\\.|[^\"\\\\])*)\",\"params\"").matcher(cls);
        return m.find() ? m.group(1) : null;
    }
}
