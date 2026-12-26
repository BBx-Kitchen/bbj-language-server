import com.sun.source.doctree.*;
import com.sun.source.tree.*;
import com.sun.source.util.*;
import javax.lang.model.element.Modifier;
import javax.tools.*;
import java.io.*;
import java.net.URI;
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
    record Field(String name, String docu) {}
    record Type(String name, String docu, List<String> ext, List<Field> fields, List<Method> constructors,
                List<Method> methods, boolean isPublic) {
        Type withMembers(String d, List<Field> f, List<Method> m) { return new Type(name, d, ext, f, constructors, m, isPublic); }
    }

    static String erase(String type) {
        String t = type.replaceAll("<.*>", "").trim();
        int dot = t.lastIndexOf('.');
        return dot >= 0 ? t.substring(dot + 1) : t;
    }

    /** Stands for {@inheritDoc} in a method description until addInherited fills it. */
    static final String INHERIT = "\uE000";

    /**
     * Types documented under another name. BBjWebManager is the current name of BBjBuiManager
     * (it extends BBjBuiManager and adds nothing); the documentation has only BBjWebManager pages,
     * kept in the folder bui/BBjBuiManager.
     */
    static final Map<String, String> PAGE_NAME = Map.of("bbjbuimanager", "bbjwebmanager");

    /**
     * Flare page text first, the source javadoc (own or inherited) where the documentation has no
     * page. Where the type declares another overload itself, the page may be about that one only
     * (BBjGrid::setDragType is about a column or cell): the inherited overload keeps its text, if any.
     */
    static Type withPages(Type t, List<Method> declared, Flare.Index idx) {
        if (idx == null) return t;
        String name = t.name().toLowerCase(Locale.ROOT), lc = PAGE_NAME.getOrDefault(name, name);
        Set<String> names = new HashSet<>(), keys = new HashSet<>();
        declared.forEach(m -> { names.add(m.name()); keys.add(m.key()); });
        List<Method> ms = new ArrayList<>();
        for (Method m : t.methods()) {
            String d = idx.methods().get(lc + "::" + m.name().toLowerCase(Locale.ROOT));
            boolean otherOverload = names.contains(m.name()) && !keys.contains(m.key());
            ms.add(d == null || otherOverload && !m.docu().isEmpty() ? m : m.withDocu(d));
        }
        String cd = idx.classes().get(lc);
        return t.withMembers(cd != null ? cd : t.docu(), t.fields(), ms);
    }

    /**
     * Adds to each type the methods it inherits from the types it extends or implements, as the
     * shipped files do (BBjWindow lists BBjControl's methods), and the descriptions of the
     * documentation pages. Supertypes are found by simple name across all generated packages, the
     * type's own package first. A method the type declares itself wins. Fields (interface constants
     * such as BBjThinClient.USER_PROPERTIES_COOKIES) are inherited the same way.
     */
    static void addInherited(Map<String, List<Type>> byPackage, Map<String, List<Type>> lookupOnly, Flare.Index idx) {
        Map<String, Map<String, Type>> byPkgName = new HashMap<>();
        Map<String, Type> byName = new HashMap<>();
        for (Map<String, List<Type>> m : List.of(byPackage, lookupOnly)) {
            m.forEach((pkg, types) -> types.forEach(t -> {
                byPkgName.computeIfAbsent(pkg, k -> new HashMap<>()).put(t.name(), t);
                byName.putIfAbsent(t.name(), t);
            }));
        }
        byPackage.forEach((pkg, types) -> types.replaceAll(t -> {
            Type full = withInherited(t, pkg, byPkgName, byName, idx, new HashSet<>(Set.of(t.name())));
            // An {@inheritDoc} that no supertype could fill.
            return full.withMembers(full.docu(), full.fields(),
                full.methods().stream().map(m -> m.withDocu(m.docu().replace(INHERIT, "").trim())).toList());
        }));
    }

    /**
     * The type with its inherited members. An inherited entry has the description of the type that
     * declares it, unless a type nearer to this one, or this one, has its own documentation page
     * for it (BBjMDI::addMenuBar, inherited from BBjTopLevelWindow).
     */
    static Type withInherited(Type t, String pkg, Map<String, Map<String, Type>> byPkgName, Map<String, Type> byName,
                              Flare.Index idx, Set<String> seen) {
        Map<String, Method> all = new LinkedHashMap<>();
        Map<String, Field> allFields = new LinkedHashMap<>();
        t.methods().forEach(m -> all.putIfAbsent(m.key(), m));
        t.fields().forEach(f -> allFields.putIfAbsent(f.name(), f));
        for (String ext : t.ext()) {
            String n = erase(ext);
            if (!seen.add(n)) continue;
            Type sup = byPkgName.getOrDefault(pkg, Map.of()).getOrDefault(n, byName.get(n));
            if (sup == null) continue;
            sup = withInherited(sup, pkg, byPkgName, byName, idx, seen);
            sup.methods().forEach(m -> all.merge(m.key(), m, (own, inherited) -> own.withDocu(
                inherited.docu().isEmpty() ? own.docu() : own.docu().replace(INHERIT, inherited.docu()))));
            sup.fields().forEach(f -> allFields.putIfAbsent(f.name(), f));
        }
        return withPages(t.withMembers(t.docu(), new ArrayList<>(allFields.values()), new ArrayList<>(all.values())), t.methods(), idx);
    }

    public static void main(String[] args) throws Exception {
        int status = run(args);
        if (status != 0) System.exit(status);
    }

    /** Exit status: 0 = written, 1 = refused, 2 = usage. */
    static int run(String[] args) throws Exception {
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
            return 2;
        }
        Files.createDirectories(out);
        Map<String, List<Type>> byPackage = new TreeMap<>();
        Set<String> refused = new TreeSet<>(), used = new HashSet<>();
        for (Path root : roots) {
            parseRoot(root, prefixes, all, onlyPackages, byPackage, refused, used);
        }
        // Packages read only so that their methods can be inherited (e.g. com.basis.bbj.proxyif).
        Map<String, List<Type>> lookupOnly = new TreeMap<>();
        if (!inheritPrefixes.isEmpty()) {
            for (Path root : roots) parseRoot(root, inheritPrefixes, all, null, lookupOnly, refused, used);
            lookupOnly.keySet().removeAll(byPackage.keySet());
        }
        Flare.Index idx = null;
        if (flare != null) {
            idx = Flare.index(flare);
            System.err.println("flare pages: " + idx.classes().size() + " classes, " + idx.methods().size() + " methods");
            if (idx.methods().isEmpty()) refused.add(flare + ": no documentation pages found");
        }
        addInherited(byPackage, lookupOnly, idx);
        if (onlyPackages != null) byPackage.keySet().retainAll(onlyPackages);
        if (!all) {
            byPackage.values().forEach(types -> types.removeIf(t -> !t.isPublic()));
            byPackage.values().removeIf(List::isEmpty);
        }
        Map<String, String> json = new TreeMap<>();
        byPackage.forEach((pkg, types) -> json.put(pkg, toJson(pkg, types)));
        refused.addAll(losses(out, json, onlyPackages, used));
        if (!refused.isEmpty()) {
            refused.forEach(System.err::println);
            if (!allowLoss) {
                System.err.println("Nothing written: an input is probably incomplete or its layout changed."
                    + " If this is intended, run it again with ALLOW_LOSS=1 (--allow-loss).");
                return 1;
            }
            System.err.println("Written anyway (ALLOW_LOSS=1).");
        }
        write(out, json);
        if (onlyPackages != null) removeUnlisted(out, prefixes, onlyPackages);
        System.err.println("packages: " + byPackage.size() + ", classes: "
            + byPackage.values().stream().mapToInt(List::size).sum());
        return 0;
    }

    /** Writes all files or none: first next to the old ones, then each is moved into place. */
    static void write(Path out, Map<String, String> json) throws IOException {
        Map<Path, Path> moves = new LinkedHashMap<>();
        try {
            for (var e : json.entrySet()) {
                Path f = out.resolve(e.getKey() + ".json"), tmp = out.resolve(e.getKey() + ".json.tmp");
                moves.put(tmp, f);
                Files.writeString(tmp, e.getValue(), StandardCharsets.UTF_8);
                // Some of the files are executable in git; keep that, or every one shows as changed.
                if (Files.exists(f) && Files.getFileStore(f).supportsFileAttributeView("posix")) {
                    Files.setPosixFilePermissions(tmp, Files.getPosixFilePermissions(f));
                }
            }
            for (var m : moves.entrySet()) Files.move(m.getKey(), m.getValue(), StandardCopyOption.REPLACE_EXISTING);
        } finally {
            for (Path tmp : moves.keySet()) Files.deleteIfExists(tmp);
        }
    }

    /**
     * Removes the files of packages that are no longer listed, but only files this generator
     * wrote: of a package under the prefixes, in its format, with classes. java.util.json and
     * com.basiscomponents.json (no classes) are hand-made and stay.
     */
    static void removeUnlisted(Path out, List<String> prefixes, Set<String> listed) throws IOException {
        List<Path> files;
        try (Stream<Path> s = Files.list(out)) { files = s.filter(p -> p.toString().endsWith(".json")).sorted().toList(); }
        for (Path f : files) {
            String pkg = f.getFileName().toString().replaceFirst("\\.json$", "");
            if (listed.contains(pkg) || prefixes.isEmpty() || !under(pkg, prefixes)) continue;
            String json = Files.readString(f);
            if (!json.startsWith(header(pkg)) || classes(json).isEmpty()) continue;
            Files.delete(f);
            System.err.println("removed " + f.getFileName() + ": the package is no longer listed");
        }
    }

    /**
     * What is wrong with the new files, also against the files already in out: a listed package
     * without classes, a class with descriptions that is gone although other sources use it, or
     * more than a tenth of a package's descriptions. A class that is gone and that nothing uses is
     * only reported: out may be from another BBj version (the 26.10 job compares with trunk's files). An input that is there but incomplete (bbjdocs with moved pages, an empty
     * checkout) shows up here and nowhere else.
     */
    static List<String> losses(Path out, Map<String, String> json, Set<String> listed, Set<String> used) throws IOException {
        Set<String> packages = new TreeSet<>(json.keySet());
        List<String> r = new ArrayList<>();
        if (listed != null) {
            packages.addAll(listed);
            if (listed.isEmpty()) r.add("the package list is empty");
        }
        for (String pkg : packages) {
            String now = json.get(pkg);
            if (now == null) {
                r.add(pkg + ": listed, but the sources have no public class in it (gone for good? take it out of packages.txt)");
                continue;
            }
            Path f = out.resolve(pkg + ".json");
            if (!Files.exists(f)) continue;
            String old = Files.readString(f);
            Map<String, Integer> oldClasses = classes(old), newClasses = classes(now);
            List<String> gone = oldClasses.keySet().stream().filter(c -> oldClasses.get(c) > 0 && !newClasses.containsKey(c)).toList();
            List<String> missing = gone.stream().filter(c -> used.contains(pkg + "." + c)).toList();
            List<String> removed = gone.stream().filter(c -> !used.contains(pkg + "." + c)).toList();
            if (!missing.isEmpty()) r.add(pkg + ": used by other sources, but missing: " + String.join(", ", missing));
            if (!removed.isEmpty()) System.err.println("note: " + pkg + ": not in these sources: " + String.join(", ", removed));
            int before = descriptions(old), after = descriptions(now);
            if (after * 10L < before * 9L) r.add(pkg + ": " + before + " descriptions before, " + after + " now");
        }
        return r;
    }

    /** Number of docu entries with text. */
    static int descriptions(String json) {
        String key = "\"docu\":\"";
        int n = 0;
        for (int i = json.indexOf(key); i >= 0; i = json.indexOf(key, i + 1)) {
            // Files written before {@inheritDoc} was resolved have it as text.
            if (!json.startsWith("\"", i + key.length()) && !json.startsWith("{@inheritDoc}\"", i + key.length())) n++;
        }
        return n;
    }

    /** The classes in a file of this format, each with its number of descriptions (its own and its members'). */
    static Map<String, Integer> classes(String json) {
        String key = "\"docu\":\"";
        Map<String, Integer> r = new TreeMap<>();
        String cls = null;
        for (int i = json.indexOf(key); i >= 0; i = json.indexOf(key, i + 1)) {
            int from = i + key.length(), to = from;
            while (to < json.length() && json.charAt(to) != '"') to += json.charAt(to) == '\\' ? 2 : 1;
            // A class is the only object with "fields" after its docu; its name comes before: "name":"X","docu"
            if (json.startsWith(",\"fields\"", to + 1)) {
                cls = json.substring(json.lastIndexOf('"', i - 3) + 1, i - 2);
                r.put(cls, 0);
            }
            if (cls != null && to > from) r.merge(cls, 1, Integer::sum);
        }
        return r;
    }

    static boolean under(String pkg, List<String> prefixes) {
        return prefixes.stream().anyMatch(p -> pkg.equals(p) || pkg.startsWith(p + "."));
    }

    /** The qualified names of the classes a source file may use: its imports, and its other names as classes of its own package. */
    static Set<String> usedNames(CompilationUnitTree cu) {
        Set<String> r = new HashSet<>(), imported = new HashSet<>(), names = new HashSet<>();
        for (ImportTree i : cu.getImports()) {
            String name = i.getQualifiedIdentifier().toString();
            r.add(name);
            if (i.isStatic()) r.add(name.substring(0, name.lastIndexOf('.')));
            else imported.add(name.substring(name.lastIndexOf('.') + 1));
        }
        new TreeScanner<Void, Void>() {
            @Override public Void visitImport(ImportTree t, Void v) { return null; }
            @Override public Void visitIdentifier(com.sun.source.tree.IdentifierTree t, Void v) {
                names.add(t.getName().toString());
                return null;
            }
            @Override public Void visitMemberSelect(MemberSelectTree t, Void v) {
                r.add(t.toString());
                return super.visitMemberSelect(t, v);
            }
        }.scan(cu, null);
        names.removeAll(imported);
        if (cu.getPackageName() != null) names.forEach(n -> r.add(cu.getPackageName() + "." + n));
        return r;
    }

    /**
     * Adds the types under root to byPackage, to broken the source files of listed packages
     * (null: all) that do not parse, and to used the classes that any source file uses.
     */
    static void parseRoot(Path root, List<String> prefixes, boolean all, Set<String> listed,
                          Map<String, List<Type>> byPackage, Set<String> broken, Set<String> used) throws IOException {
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
                Map<URI, String> errors = new HashMap<>();
                DiagnosticListener<JavaFileObject> listener = d -> {
                    // A character that is not UTF-8 is an error too, but the file still parses.
                    if (d.getKind() != Diagnostic.Kind.ERROR || d.getSource() == null || d.getCode().contains("illegal.char.for.encoding")) return;
                    errors.putIfAbsent(d.getSource().toUri(), d.getSource().getName() + ":" + d.getLineNumber()
                        + ": does not parse: " + d.getMessage(Locale.ROOT));
                };
                JavacTask task = (JavacTask) compiler.getTask(null, fm, listener, List.of("-proc:none"), null,
                    fm.getJavaFileObjectsFromFiles(batch));
                DocTrees docTrees = DocTrees.instance(task);
                for (CompilationUnitTree cu : task.parse()) {
                    String error = errors.get(cu.getSourceFile().toUri());
                    if (cu.getPackageName() == null) {
                        // Cut off before the package line: go by the folder.
                        String folder = Path.of(cu.getSourceFile().toUri()).getParent().toString().replace(File.separatorChar, '.');
                        if (error != null && (listed != null ? listed : prefixes).stream().anyMatch(p -> folder.endsWith("." + p))) broken.add(error);
                        continue;
                    }
                    String pkg = cu.getPackageName().toString();
                    used.addAll(usedNames(cu));
                    if (!prefixes.isEmpty() && !under(pkg, prefixes)) continue;
                    if (error != null && (listed == null || listed.contains(pkg))) broken.add(error);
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
            String line = tb.toString().replace(INHERIT, "").replaceAll("\\s+", " ").replaceFirst(": [:\\-\u2013\u2014]+ *", ": ").trim();
            // A tag without text: "Parameter p_x" alone, as the hand-made files listed it; others dropped.
            if (line.endsWith(":") && line.startsWith("Parameter ")) line = line.substring(0, line.length() - 1);
            if (!line.endsWith(":")) tags.append("\n\n").append(line);
        }
        // Only a method's own text can be filled from a supertype.
        String body = t instanceof MethodTree mt && mt.getReturnType() != null ? sb.toString() : sb.toString().replace(INHERIT, "");
        String all = deprecated.toString().replace(INHERIT, "") + body + tags;
        return all.replaceAll("[ \\t]*\\n[ \\t]*", "\n").replaceAll("\\n{3,}", "\n\n").trim();
    }

    static void render(DocTree d, StringBuilder sb) {
        switch (d.getKind()) {
            case TEXT -> sb.append(((TextTree) d).getBody());
            case INHERIT_DOC -> sb.append(INHERIT);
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
                String n = ((StartElementTree) d).getName().toString().toLowerCase(Locale.ROOT);
                if (n.equals("p") || n.equals("br")) sb.append("\n\n");
                else if (n.equals("li")) sb.append("\n- ");
                else if (n.equals("code") || n.equals("tt")) sb.append("`");
            }
            case END_ELEMENT -> {
                String n = ((EndElementTree) d).getName().toString().toLowerCase(Locale.ROOT);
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
    static String header(String pkg) {
        return "{\"name\":" + q(pkg) + ",\"version\":" + q(pkg) + ",\"docu\":\"BBjAPI Class Hierarchy\",\"classes\":[";
    }

    static String toJson(String pkg, List<Type> types) {
        StringBuilder sb = new StringBuilder();
        sb.append(header(pkg));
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
