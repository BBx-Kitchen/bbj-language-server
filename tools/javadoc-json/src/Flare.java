import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.regex.*;
import java.util.stream.Stream;

/**
 * Reads the MadCap Flare sources of the BASIS documentation (bbjdocs.git, folder Content) and
 * gives the description of each BBj object and method page, as text with
 * a closing "[Docs](...)" link to the page on documentation.basis.cloud.
 * A class page has the bare class name as its h1 ("BBjWindow"); a method page has
 * "Class::method" ("BBjWindow::addButton"). Keys are lower case. The description is the
 * section under the heading "Description" (one page says "Descriptions").
 */
class Flare {
    static final String BASE = "https://documentation.basis.cloud/BASISHelp/WebHelp/";

    record Index(Map<String, String> classes, Map<String, String> methods) {}

    static final Pattern H1 = Pattern.compile("<h1[^>]*>(.*?)</h1>", Pattern.DOTALL);
    /** The section ends at the next h2, except a "Note:" box inside it (div class="note" with its own h2). */
    static final Pattern DESC = Pattern.compile("<h2[^>]*>\\s*Descriptions?\\s*</h2>(.*?)(?=<h2(?![^>]*>\\s*Notes?\\s*:?\\s*</h2>)|</body>)", Pattern.DOTALL);
    static final Pattern LINK = Pattern.compile("<a\\s[^>]*?href=\"([^\"]+)\"[^>]*>(.*?)</a>", Pattern.DOTALL);
    static final Pattern IDENT = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*");

    static Index index(Path flareRoot) throws IOException {
        Path content = Files.isDirectory(flareRoot.resolve("Content")) ? flareRoot.resolve("Content") : flareRoot;
        Map<String, String> classes = new HashMap<>(), methods = new HashMap<>(), doubtful = new LinkedHashMap<>();
        List<Path> pages;
        try (Stream<Path> s = Files.walk(content)) {
            // Most pages are .htm; about 130 newer ones are .html (BBjPrintPreviewBuilder, BBjForm).
            pages = s.filter(p -> p.toString().endsWith(".htm") || p.toString().endsWith(".html")).sorted().toList();
        }
        for (Path page : pages) {
            String html;
            // Lenient: some pages are not valid UTF-8; Files.readString would throw and skip them.
            try { html = new String(Files.readAllBytes(page), StandardCharsets.UTF_8); }
            catch (IOException e) { continue; }
            Matcher h = H1.matcher(html);
            if (!h.find()) continue;
            String title = text(h.group(1)).replaceAll("\\s+", " ").trim();
            if (title.startsWith("Interface ")) title = title.substring("Interface ".length()).trim();
            Matcher d = DESC.matcher(html);
            if (!d.find()) continue;
            String rel = content.relativize(page).toString().replace('\\', '/');
            String docu = markdown(d.group(1), rel);
            if (docu.isEmpty()) continue;
            docu = docu + "\n\n[Docs](" + BASE + rel + ")";
            int sep = title.indexOf("::");
            if (sep > 0) {
                String cls = title.substring(0, sep).trim(), m = title.substring(sep + 2).trim();
                int paren = m.indexOf('(');
                if (paren > 0) m = m.substring(0, paren).trim();
                if (!IDENT.matcher(cls).matches() || !IDENT.matcher(m).matches()) continue;
                String key = (cls + "::" + m).toLowerCase(Locale.ROOT);
                // A page named Class_method.htm whose title names another method or class: either the
                // title or the file name is a copy-paste error (bbjeditbox_getmaxlength.htm is titled
                // BBjEditBox::setMaxLength, BBjTabDeselectedEvent_getTitle.htm BBjTabSelectedEvent::getTitle).
                // Such a page fills only keys no other page has, for both names. (Some file names only
                // have more before the class: interface_commongrid_getcolumnstyle.htm.)
                String stem = page.getFileName().toString().replaceFirst("\\.html?$", "").toLowerCase(Locale.ROOT);
                int us = stem.lastIndexOf('_');
                String fileKey = us > 0 && us < stem.length() - 1 ? stem.substring(0, us) + "::" + stem.substring(us + 1) : key;
                if (fileKey.equals(key)) {
                    methods.putIfAbsent(key, docu);
                } else {
                    doubtful.putIfAbsent(key, docu);
                    doubtful.putIfAbsent(fileKey, docu);
                }
            } else {
                // Class titles: "BBjWindow", also "BBjPrintPreview Methods", "BBjHttpSession (Deprecated)",
                // "BBjWebManager / BBjBuiManager" (one page for both names).
                String t = title.replaceFirst("\\s*\\(Deprecated\\)$", "").replaceFirst("\\s+Methods$", "");
                for (String name : t.split("\\s*/\\s*")) {
                    if (IDENT.matcher(name).matches()) classes.putIfAbsent(name.toLowerCase(Locale.ROOT), docu);
                }
            }
        }
        doubtful.forEach(methods::putIfAbsent);
        return new Index(classes, methods);
    }

    /** The description section as text: paragraphs kept, links reduced to their text, other tags dropped. */
    static String markdown(String html, String relPage) {
        StringBuilder sb = new StringBuilder();
        Matcher l = LINK.matcher(html);
        int last = 0;
        while (l.find()) {
            sb.append(html, last, l.start());
            // Only the link text: the hover escapes all Markdown in a description except the
            // closing [Docs](...) link (issue #524), so an inline link would show as raw text.
            sb.append(text(l.group(2)).trim());
            last = l.end();
        }
        sb.append(html.substring(last));
        // Paragraphs: <p>, <br>, and the h2 of a "Note:" box, which stands on its own line.
        String s = sb.toString().replaceAll("(?i)<p(\\s[^>]*)?>|<br\\s*/?>|<h2[^>]*>|</h2>", "\u0000");
        String[] paras = text(s).split("\u0000");
        List<String> out = new ArrayList<>();
        for (String p : paras) {
            String t = p.replaceAll("\\s+", " ").trim();
            if (!t.isEmpty()) out.add(t);
        }
        return String.join("\n\n", out);
    }

    static String text(String html) {
        return html.replaceAll("(?s)<[^>\u0000]*>", "")
            .replace("&#160;", " ").replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">")
            .replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&");
    }
}
