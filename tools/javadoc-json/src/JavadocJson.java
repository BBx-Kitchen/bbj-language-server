import com.sun.source.doctree.*;
import com.sun.source.tree.*;
import com.sun.source.util.*;
import javax.lang.model.element.Modifier;
import javax.tools.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.stream.*;

/**
 * Writes one {@code <package>.json} per Java package, in the format the BBj language server
 * reads (bbj-vscode/src/language/java-javadoc.ts): classes with name, docu, extends, methods
 * with name, docu, params (name, type as written) and returnType. Parses the sources only
 * (no classpath needed); descriptions come from the source javadoc.
 *
 * Usage: see README.md.
 */
public class JavadocJson {

    record Param(String name, String type) {}
    record Method(String name, String docu, List<Param> params, String returnType) {
        String key() { return name + params.stream().map(p -> erase(p.type())).collect(Collectors.joining(",", "(", ")")); }
        Method withDocu(String d) { return new Method(name, d, params, returnType); }
    }
    record Field(String name, String docu) {
        Field withDocu(String d) { return new Field(name, d); }
    }
    record Type(String name, String docu, List<String> ext, List<Field> fields, List<Method> constructors,
                List<Method> methods, boolean isPublic) {
        Type withMembers(String d, List<Field> f, List<Method> m) { return new Type(name, d, ext, f, constructors, m, isPublic); }
    }

    static String erase(String type) {
        String t = type.replaceAll("<.*>", "").trim();
        int dot = t.lastIndexOf('.');
        return dot >= 0 ? t.substring(dot + 1) : t;
    }

    /**
     * Types documented under another name. BBjWebManager is the current name of BBjBuiManager
     * (it extends BBjBuiManager and adds nothing); the documentation has only BBjWebManager pages,
     * kept in the folder bui/BBjBuiManager.
     */
    static final Map<String, String> PAGE_NAME = Map.of("bbjbuimanager", "bbjwebmanager");

    /** Flare page text first, the source javadoc where the documentation has no page. */
    static void applyFlare(Map<String, List<Type>> byPackage, Flare.Index idx) {
        for (List<Type> types : byPackage.values()) {
            for (int i = 0; i < types.size(); i++) {
                Type t = types.get(i);
                String lc = PAGE_NAME.getOrDefault(t.name().toLowerCase(), t.name().toLowerCase());
                List<Method> ms = new ArrayList<>();
                for (Method m : t.methods()) {
                    String d = idx.methods().get(lc + "::" + m.name().toLowerCase());
                    ms.add(d != null ? m.withDocu(d) : m);
                }
                List<Field> fs = new ArrayList<>();
                for (Field f : t.fields()) {
                    String d = idx.methods().get(lc + "::" + f.name().toLowerCase());
                    fs.add(d != null ? f.withDocu(d) : f);
                }
                String cd = idx.classes().get(lc);
                types.set(i, t.withMembers(cd != null ? cd : t.docu(), fs, ms));
            }
        }
    }

    /**
     * Adds to each type the methods it inherits from the types it extends or implements, as the
     * shipped files do (BBjWindow lists BBjControl's methods). Supertypes are found by simple name
     * across all generated packages, the type's own package first; the inherited entry keeps the
     * description of the type that declares it. A method the type declares itself wins. Fields
     * (interface constants such as BBjThinClient.USER_PROPERTIES_COOKIES) are inherited the same way.
     */
    static void addInherited(Map<String, List<Type>> byPackage, Map<String, List<Type>> lookupOnly) {
        Map<String, Map<String, Type>> byPkgName = new HashMap<>();
        Map<String, Type> byName = new HashMap<>();
        for (Map<String, List<Type>> m : List.of(byPackage, lookupOnly)) {
            m.forEach((pkg, types) -> types.forEach(t -> {
                byPkgName.computeIfAbsent(pkg, k -> new HashMap<>()).put(t.name(), t);
                byName.putIfAbsent(t.name(), t);
            }));
        }
        for (var e : byPackage.entrySet()) {
            List<Type> types = e.getValue();
            for (int i = 0; i < types.size(); i++) {
                Type t = types.get(i);
                Map<String, Method> all = new LinkedHashMap<>();
                Map<String, Field> allFields = new LinkedHashMap<>();
                t.methods().forEach(m -> all.putIfAbsent(m.key(), m));
                t.fields().forEach(f -> allFields.putIfAbsent(f.name(), f));
                collect(t, e.getKey(), byPkgName, byName, all, allFields, new HashSet<>(Set.of(t.name())));
                types.set(i, t.withMembers(t.docu(), new ArrayList<>(allFields.values()), new ArrayList<>(all.values())));
            }
        }
    }

    static void collect(Type t, String pkg, Map<String, Map<String, Type>> byPkgName, Map<String, Type> byName,
                        Map<String, Method> all, Map<String, Field> allFields, Set<String> seen) {
        for (String ext : t.ext()) {
            String n = erase(ext);
            if (!seen.add(n)) continue;
            Type sup = byPkgName.getOrDefault(pkg, Map.of()).getOrDefault(n, byName.get(n));
            if (sup == null) continue;
            sup.methods().forEach(m -> all.putIfAbsent(m.key(), m));
            sup.fields().forEach(f -> allFields.putIfAbsent(f.name(), f));
            collect(sup, pkg, byPkgName, byName, all, allFields, seen);
        }
    }

    public static void main(String[] args) throws Exception {
        Path out = null;
        List<String> prefixes = new ArrayList<>();
        List<String> inheritPrefixes = new ArrayList<>();
        Set<String> onlyPackages = null;
        List<Path> roots = new ArrayList<>();
        boolean all = false;
        boolean allowLoss = false;
        Path flare = null;
        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--out" -> out = Path.of(args[++i]);
                case "--prefix" -> prefixes.add(args[++i]);
                case "--inherit-prefix" -> inheritPrefixes.add(args[++i]);
                case "--packages" -> onlyPackages = Files.readAllLines(Path.of(args[++i])).stream()
                    .map(String::trim).filter(l -> !l.isEmpty() && !l.startsWith("#")).collect(Collectors.toSet());
                case "--all-visibility" -> all = true;
                case "--allow-loss" -> allowLoss = true;
                case "--flare" -> flare = Path.of(args[++i]);
                default -> roots.add(Path.of(args[i]));
            }
        }
        if (out == null || roots.isEmpty()) {
            System.err.println("usage: --out DIR --prefix PKG... SOURCE_ROOT...");
            System.exit(2);
        }
        Files.createDirectories(out);
        Map<String, List<Type>> byPackage = new TreeMap<>();
        for (Path root : roots) {
            parseRoot(root, prefixes, all, byPackage);
        }
        // Packages read only so that their methods can be inherited (e.g. com.basis.bbj.proxyif).
        Map<String, List<Type>> lookupOnly = new TreeMap<>();
        if (!inheritPrefixes.isEmpty()) {
            for (Path root : roots) parseRoot(root, inheritPrefixes, all, lookupOnly);
            lookupOnly.keySet().removeAll(byPackage.keySet());
        }
        if (flare != null) {
            Flare.Index idx = Flare.index(flare);
            System.err.println("flare pages: " + idx.classes().size() + " classes, " + idx.methods().size() + " methods");
            applyFlare(byPackage, idx);
            applyFlare(lookupOnly, idx);
        }
        addInherited(byPackage, lookupOnly);
        if (onlyPackages != null) byPackage.keySet().retainAll(onlyPackages);
        if (!all) {
            byPackage.values().forEach(types -> types.removeIf(t -> !t.isPublic()));
            byPackage.values().removeIf(List::isEmpty);
        }
        Map<String, String> json = new TreeMap<>();
        byPackage.forEach((pkg, types) -> json.put(pkg, toJson(pkg, types)));
        List<String> lost = losses(out, json, onlyPackages);
        if (!lost.isEmpty() && !allowLoss) {
            lost.forEach(System.err::println);
            System.err.println("nothing written: an input is probably incomplete or its layout changed (--allow-loss writes anyway)");
            System.exit(1);
        }
        for (var e : json.entrySet()) {
            Path f = out.resolve(e.getKey() + ".json");
            Files.writeString(f, e.getValue(), StandardCharsets.UTF_8);
        }
        System.err.println("packages: " + byPackage.size() + ", classes: "
            + byPackage.values().stream().mapToInt(List::size).sum());
    }

    /**
     * What the new files would lose against the files already in out: a listed package that is no
     * longer generated, or more than a tenth of a package's descriptions. An input that is there
     * but incomplete (bbjdocs with moved pages, an empty checkout) shows up here and nowhere else.
     */
    static List<String> losses(Path out, Map<String, String> json, Set<String> listed) throws IOException {
        Set<String> packages = new TreeSet<>(json.keySet());
        if (listed != null) packages.addAll(listed);
        List<String> r = new ArrayList<>();
        for (String pkg : packages) {
            Path f = out.resolve(pkg + ".json");
            if (!Files.exists(f)) continue;
            String now = json.get(pkg);
            int before = descriptions(Files.readString(f)), after = now == null ? 0 : descriptions(now);
            // A file without classes (com.basiscomponents) has nothing to lose.
            if (now == null && before > 1) r.add(pkg + ": no longer generated");
            else if (now != null && after * 10L < before * 9L) r.add(pkg + ": " + before + " descriptions before, " + after + " now");
        }
        return r;
    }

    /** Number of docu entries with text. */
    static int descriptions(String json) {
        String key = "\"docu\":\"";
        int n = 0;
        for (int i = json.indexOf(key); i >= 0; i = json.indexOf(key, i + 1)) {
            if (json.charAt(i + key.length()) != '"') n++;
        }
        return n;
    }

    static void parseRoot(Path root, List<String> prefixes, boolean all, Map<String, List<Type>> byPackage) throws IOException {
        List<File> files;
        try (Stream<Path> s = Files.walk(root)) {
            files = s.filter(p -> p.toString().endsWith(".java"))
                .filter(p -> !p.toString().contains("/src/test/"))
                .map(Path::toFile).toList();
        }
        if (files.isEmpty()) return;
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        try (StandardJavaFileManager fm = compiler.getStandardFileManager(null, null, StandardCharsets.UTF_8)) {
            // Files are filtered by their declared package, so parse in batches.
            for (int from = 0; from < files.size(); from += 500) {
                var batch = files.subList(from, Math.min(files.size(), from + 500));
                JavacTask task = (JavacTask) compiler.getTask(null, fm, d -> {}, List.of("-proc:none"), null,
                    fm.getJavaFileObjectsFromFiles(batch));
                DocTrees docTrees = DocTrees.instance(task);
                for (CompilationUnitTree cu : task.parse()) {
                    if (cu.getPackageName() == null) continue;
                    String pkg = cu.getPackageName().toString();
                    if (!prefixes.isEmpty() && prefixes.stream().noneMatch(p -> pkg.equals(p) || pkg.startsWith(p + "."))) continue;
                    for (Tree t : cu.getTypeDecls()) {
                        if (t instanceof ClassTree ct) {
                            Type type = type(cu, ct, docTrees, all);
                            if (type != null) byPackage.computeIfAbsent(pkg, k -> new ArrayList<>()).add(type);
                        }
                    }
                }
            }
        }
    }

    static Type type(CompilationUnitTree cu, ClassTree ct, DocTrees docTrees, boolean all) {
        // Non-public types are parsed too, because a public type inherits their public methods,
        // but they are not written out (main).
        boolean pub = ct.getModifiers().getFlags().contains(Modifier.PUBLIC);
        boolean iface = ct.getKind() == Tree.Kind.INTERFACE || ct.getKind() == Tree.Kind.ANNOTATION_TYPE;
        List<String> ext = new ArrayList<>();
        if (ct.getExtendsClause() != null) ext.add(ct.getExtendsClause().toString());
        ct.getImplementsClause().forEach(i -> ext.add(i.toString()));
        List<Method> methods = new ArrayList<>(), constructors = new ArrayList<>();
        List<Field> fields = new ArrayList<>();
        for (Tree m : ct.getMembers()) {
            ModifiersTree mods = m instanceof MethodTree mt ? mt.getModifiers()
                : m instanceof VariableTree vt ? vt.getModifiers() : null;
            if (mods == null) continue;
            var flags = mods.getFlags();
            // What BBj code can call: public, and protected for a BBj class that extends the type
            // (bug 35686, Stephan 2026-12-23). Interface members are public unless private.
            boolean visible = iface ? !flags.contains(Modifier.PRIVATE)
                : flags.contains(Modifier.PUBLIC) || flags.contains(Modifier.PROTECTED);
            if (!visible && !all) continue;
            if (m instanceof VariableTree vt) {
                fields.add(new Field(vt.getName().toString(), docu(cu, vt, docTrees)));
                continue;
            }
            MethodTree mt = (MethodTree) m;
            List<Param> params = mt.getParameters().stream()
                .map(p -> new Param(p.getName().toString(), p.getType().toString())).toList();
            if (mt.getReturnType() == null) {
                // Constructor; the hand-made files had them as methods named <init> (unused by the editor).
                constructors.add(new Method(ct.getSimpleName().toString(), docu(cu, mt, docTrees), params, null));
            } else {
                methods.add(new Method(mt.getName().toString(), docu(cu, mt, docTrees), params, mt.getReturnType().toString()));
            }
        }
        return new Type(ct.getSimpleName().toString(), docu(cu, ct, docTrees), ext, fields, constructors, methods, pub);
    }

    static String docu(CompilationUnitTree cu, Tree t, DocTrees docTrees) {
        DocCommentTree dc = docTrees.getDocCommentTree(TreePath.getPath(cu, t));
        if (dc == null) return "";
        StringBuilder sb = new StringBuilder();
        for (DocTree d : dc.getFullBody()) render(d, sb);
        // Block tags as plain text, one paragraph each: the hover escapes Markdown (issue #524).
        StringBuilder tags = new StringBuilder(), deprecated = new StringBuilder();
        for (DocTree b : dc.getBlockTags()) {
            StringBuilder tb = new StringBuilder();
            switch (b.getKind()) {
                case PARAM -> {
                    ParamTree p = (ParamTree) b;
                    tb.append("Parameter ").append(p.isTypeParameter() ? "<" + p.getName() + ">" : p.getName()).append(": ");
                    p.getDescription().forEach(x -> render(x, tb));
                }
                case RETURN -> { tb.append("Returns: "); ((com.sun.source.doctree.ReturnTree) b).getDescription().forEach(x -> render(x, tb)); }
                case THROWS, EXCEPTION -> {
                    ThrowsTree th = (ThrowsTree) b;
                    tb.append("Throws ").append(th.getExceptionName()).append(": ");
                    th.getDescription().forEach(x -> render(x, tb));
                }
                case DEPRECATED -> {
                    deprecated.append("Deprecated: ");
                    ((DeprecatedTree) b).getBody().forEach(x -> render(x, deprecated));
                    deprecated.append("\n\n");
                    continue;
                }
                default -> { continue; }
            }
            String line = tb.toString().replaceAll("\\s+", " ").replaceFirst(": [:\\-\u2013\u2014]+ *", ": ").trim();
            // A tag without text: "Parameter p_x" alone, as the hand-made files listed it; others dropped.
            if (line.endsWith(":") && line.startsWith("Parameter ")) line = line.substring(0, line.length() - 1);
            if (!line.endsWith(":")) tags.append("\n\n").append(line);
        }
        String all = deprecated + sb.toString() + tags;
        return all.replaceAll("[ \\t]*\\n[ \\t]*", "\n").replaceAll("\\n{3,}", "\n\n").trim();
    }

    static void render(DocTree d, StringBuilder sb) {
        switch (d.getKind()) {
            case TEXT -> sb.append(((TextTree) d).getBody());
            case CODE, LITERAL -> {
                String body = ((com.sun.source.doctree.LiteralTree) d).getBody().getBody();
                sb.append(d.getKind() == DocTree.Kind.CODE ? "`" + body + "`" : body);
            }
            case LINK, LINK_PLAIN -> {
                LinkTree l = (LinkTree) d;
                if (!l.getLabel().isEmpty()) l.getLabel().forEach(x -> render(x, sb));
                else sb.append("`").append(l.getReference().getSignature().replaceFirst("^#", "")).append("`");
            }
            case START_ELEMENT -> {
                String n = ((StartElementTree) d).getName().toString().toLowerCase();
                if (n.equals("p") || n.equals("br")) sb.append("\n\n");
                else if (n.equals("li")) sb.append("\n- ");
                else if (n.equals("code") || n.equals("tt")) sb.append("`");
            }
            case END_ELEMENT -> {
                String n = ((EndElementTree) d).getName().toString().toLowerCase();
                if (n.equals("code") || n.equals("tt")) sb.append("`");
            }
            case ENTITY -> {
                String n = ((EntityTree) d).getName().toString();
                sb.append(switch (n) { case "lt" -> "<"; case "gt" -> ">"; case "amp" -> "&"; case "nbsp" -> " "; case "quot" -> "\""; default -> "&" + n + ";"; });
            }
            default -> sb.append(d.toString());
        }
    }

    // --- minimal JSON writer, same key order as the shipped files ---
    static String toJson(String pkg, List<Type> types) {
        StringBuilder sb = new StringBuilder();
        sb.append("{\"name\":").append(q(pkg)).append(",\"version\":").append(q(pkg))
          .append(",\"docu\":\"BBjAPI Class Hierarchy\",\"classes\":[");
        types.sort(Comparator.comparing(Type::name));
        for (int i = 0; i < types.size(); i++) {
            Type t = types.get(i);
            if (i > 0) sb.append(',');
            sb.append("{\"name\":").append(q(t.name())).append(",\"docu\":").append(q(t.docu())).append(",\"fields\":[");
            for (int j = 0; j < t.fields().size(); j++) {
                if (j > 0) sb.append(',');
                sb.append("{\"name\":").append(q(t.fields().get(j).name())).append(",\"docu\":").append(q(t.fields().get(j).docu())).append('}');
            }
            sb.append("],\"constructors\":[");
            methods(sb, t.constructors());
            sb.append("],\"methods\":[");
            methods(sb, t.methods());
            sb.append("]");
            if (!t.ext().isEmpty()) {
                sb.append(",\"extends\":[").append(t.ext().stream().map(JavadocJson::q).collect(Collectors.joining(","))).append(']');
            }
            sb.append('}');
        }
        return sb.append("]}").toString();
    }

    static void methods(StringBuilder sb, List<Method> ms) {
        for (int j = 0; j < ms.size(); j++) {
            Method m = ms.get(j);
            if (j > 0) sb.append(',');
            sb.append("{\"name\":").append(q(m.name())).append(",\"docu\":").append(q(m.docu())).append(",\"params\":[");
            for (int k = 0; k < m.params().size(); k++) {
                if (k > 0) sb.append(',');
                sb.append("{\"name\":").append(q(m.params().get(k).name())).append(",\"type\":").append(q(m.params().get(k).type())).append('}');
            }
            sb.append(']');
            if (m.returnType() != null) sb.append(",\"returnType\":").append(q(m.returnType()));
            sb.append('}');
        }
    }

    static String q(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> { if (c < 0x20) sb.append(String.format("\\u%04x", (int) c)); else sb.append(c); }
            }
        }
        return sb.append('"').toString();
    }
}
